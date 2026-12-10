package handlers

import (
	"errors"
	"net/http"
	"strconv"
	"strings"

	"messagebox-api-go/internal/apierror"
	"messagebox-api-go/internal/database"
	"messagebox-api-go/internal/models"

	"github.com/gin-gonic/gin"
	"github.com/gin-gonic/gin/binding"
	"github.com/go-playground/validator/v10"
	"golang.org/x/crypto/bcrypt"
	"gorm.io/gorm"
)

const (
	defaultUserPageSize = 10
	maxUserPageSize     = 100
)

// userSummary is what other users see: no email, IP address or timestamps
type userSummary struct {
	ID        uint   `json:"id"`
	Username  string `json:"username"`
	FirstName string `json:"firstName"`
	LastName  string `json:"lastName"`
}

// userView returns the full record for the caller's own account and a summary for anyone else
func userView(c *gin.Context, user models.User) any {
	if user.ID == callerID(c) {
		return user
	}
	return userSummary{ID: user.ID, Username: user.Username, FirstName: user.FirstName, LastName: user.LastName}
}

func GetUsers(c *gin.Context) {
	var limit, page int
	if c.Param("id") != "" {
		limit, _ = strconv.Atoi(c.Param("id"))
		page, _ = strconv.Atoi(c.Param("page"))
	} else {
		limit, _ = strconv.Atoi(c.DefaultQuery("limit", "10"))
		page, _ = strconv.Atoi(c.DefaultQuery("page", "1"))
	}
	if limit <= 0 {
		limit = defaultUserPageSize
	}
	limit = min(limit, maxUserPageSize)
	if page <= 0 {
		page = 1
	}

	var users []models.User
	database.DB.Order("id").Limit(limit).Offset((page - 1) * limit).Find(&users)
	views := make([]any, 0, len(users))
	for _, user := range users {
		views = append(views, userView(c, user))
	}
	c.JSON(http.StatusOK, views)
}

func GetUser(c *gin.Context) {
	id := c.Param("id")
	var user models.User
	if err := database.DB.
		Where("id = ? OR username = ? OR email = ?", id, id, id).
		First(&user).Error; err != nil {
		apierror.Send(c, http.StatusNotFound, "User not found")
		return
	}
	c.JSON(http.StatusOK, userView(c, user))
}

// Validation matches the Python API; RegisterValidators defines the username and maxbytes rules
type createUserRequest struct {
	Username      string  `json:"username"      binding:"required,max=255,username"`
	Email         string  `json:"email"         binding:"required,email,max=255"`
	Password      string  `json:"password"      binding:"required,min=8,maxbytes=72"`
	FirstName     string  `json:"firstName"     binding:"required,max=255"`
	LastName      string  `json:"lastName"      binding:"required,max=255"`
	DeviceAddress *string `json:"deviceAddress" binding:"omitempty,max=255"`
}

func CreateUser(c *gin.Context) {
	var req createUserRequest
	if err := c.ShouldBindJSON(&req); err != nil {
		apierror.Validation(c, err)
		return
	}

	hash, err := bcrypt.GenerateFromPassword([]byte(req.Password), 10)
	if err != nil {
		apierror.Send(c, http.StatusInternalServerError, "Internal Server Error")
		return
	}

	user := models.User{
		Username:      req.Username,
		Email:         req.Email,
		PasswordHash:  string(hash),
		FirstName:     req.FirstName,
		LastName:      req.LastName,
		DeviceAddress: req.DeviceAddress,
	}
	// No existence pre-check: the unique index decides, so a concurrent insert of the same name also gets 409
	if err := database.DB.Create(&user).Error; err != nil {
		sendWriteError(c, err)
		return
	}
	c.JSON(http.StatusCreated, user)
}

// userUpdateFields is the allow-list of updatable fields, validated like createUserRequest
type userUpdateFields struct {
	Username      *string `json:"username"      binding:"omitempty,max=255,username"`
	Email         *string `json:"email"         binding:"omitempty,email,max=255"`
	Password      *string `json:"password"      binding:"omitempty,min=8,maxbytes=72"`
	FirstName     *string `json:"firstName"     binding:"omitempty,max=255"`
	LastName      *string `json:"lastName"      binding:"omitempty,max=255"`
	DeviceAddress *string `json:"deviceAddress" binding:"omitempty,max=255"`
}

type updateUserRequest struct {
	ID         models.ID         `json:"id"         binding:"required"`
	UserUpdate *userUpdateFields `json:"userUpdate" binding:"required"`
}

func UpdateUser(c *gin.Context) {
	var req updateUserRequest
	if err := c.ShouldBindJSON(&req); err != nil {
		apierror.Validation(c, err)
		return
	}
	if !requireCaller(c, req.ID) {
		return
	}

	var user models.User
	if err := database.DB.First(&user, uint(req.ID)).Error; err != nil {
		apierror.Send(c, http.StatusNotFound, "User not found")
		return
	}

	updates := map[string]any{}
	u := req.UserUpdate
	if u.Username != nil {
		updates["username"] = *u.Username
	}
	if u.Email != nil {
		updates["email"] = *u.Email
	}
	if u.FirstName != nil {
		updates["first_name"] = *u.FirstName
	}
	if u.LastName != nil {
		updates["last_name"] = *u.LastName
	}
	if u.DeviceAddress != nil {
		updates["device_address"] = *u.DeviceAddress
	}
	if u.Password != nil {
		hash, err := bcrypt.GenerateFromPassword([]byte(*u.Password), 10)
		if err != nil {
			apierror.Send(c, http.StatusInternalServerError, "Internal Server Error")
			return
		}
		updates["password_hash"] = string(hash)
	}

	// Updates copies the new values into user, so the response is the updated record
	if err := database.DB.Model(&user).Updates(updates).Error; err != nil {
		sendWriteError(c, err)
		return
	}
	c.JSON(http.StatusOK, user)
}

func DeleteUser(c *gin.Context) {
	userID, err := strconv.ParseUint(c.Param("id"), 10, 64)
	if err != nil {
		apierror.Send(c, http.StatusBadRequest, "Invalid id")
		return
	}
	var user models.User
	if err := database.DB.First(&user, userID).Error; err != nil {
		apierror.Send(c, http.StatusNotFound, "User not found")
		return
	}
	// The other party keeps the conversation; the deleted user's side shows as a deleted user
	err = database.DB.Transaction(func(tx *gorm.DB) error {
		if err := tx.Model(&models.Message{}).Where("sender_id = ?", user.ID).Update("sender_id", nil).Error; err != nil {
			return err
		}
		if err := tx.Model(&models.Message{}).Where("recipient_id = ?", user.ID).Update("recipient_id", nil).Error; err != nil {
			return err
		}
		return tx.Delete(&user).Error
	})
	if err != nil {
		apierror.Send(c, http.StatusInternalServerError, "Internal Server Error")
		return
	}
	c.JSON(http.StatusOK, user)
}

// RegisterValidators adds the binding rules the user requests use, matching the Python API:
// "username" rejects numeric names and names with @, so a username can't be mistaken for an id or email;
// "maxbytes" limits UTF-8 length, since bcrypt ignores everything past 72 bytes
func RegisterValidators() {
	engine, ok := binding.Validator.Engine().(*validator.Validate)
	if !ok {
		return
	}
	engine.RegisterValidation("username", func(fl validator.FieldLevel) bool {
		username := fl.Field().String()
		_, numericErr := strconv.Atoi(username)
		return numericErr != nil && !strings.Contains(username, "@")
	})
	engine.RegisterValidation("maxbytes", func(fl validator.FieldLevel) bool {
		limit, err := strconv.Atoi(fl.Param())
		return err == nil && len(fl.Field().String()) <= limit
	})
}

// sendWriteError maps a unique-key violation to 409; anything else is unexpected
func sendWriteError(c *gin.Context, err error) {
	if errors.Is(err, gorm.ErrDuplicatedKey) {
		apierror.Send(c, http.StatusConflict, "Username or email already exists")
		return
	}
	apierror.Send(c, http.StatusInternalServerError, "Internal Server Error")
}
