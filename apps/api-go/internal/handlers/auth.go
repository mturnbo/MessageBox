package handlers

import (
	"net/http"
	"time"

	"messagebox-api-go/internal/apierror"
	"messagebox-api-go/internal/database"
	"messagebox-api-go/internal/middleware"
	"messagebox-api-go/internal/models"

	"github.com/gin-gonic/gin"
	"golang.org/x/crypto/bcrypt"
)

// Cost-12 bcrypt hash (the same one Node uses) compared against for unknown users, so they take as long as a wrong password
const dummyPasswordHash = "$2b$12$Q5LeKKxjrqPEr8DEtozmfeDflxCMMRPT7kGQALi2/2PWBdDvBYbGm"

// username may also be an email address, as in Node and Python
type loginRequest struct {
	Username string `json:"username"`
	Password string `json:"password"`
}

func Login(c *gin.Context) {
	var req loginRequest
	if err := c.ShouldBindJSON(&req); err != nil || req.Username == "" || req.Password == "" {
		apierror.Send(c, http.StatusBadRequest, "username and password are required")
		return
	}

	var user models.User
	if err := database.DB.Where("username = ? OR email = ?", req.Username, req.Username).First(&user).Error; err != nil {
		_ = bcrypt.CompareHashAndPassword([]byte(dummyPasswordHash), []byte(req.Password))
		apierror.Send(c, http.StatusUnauthorized, "Invalid credentials")
		return
	}

	if err := bcrypt.CompareHashAndPassword([]byte(user.PasswordHash), []byte(req.Password)); err != nil {
		apierror.Send(c, http.StatusUnauthorized, "Invalid credentials")
		return
	}

	if err := database.DB.Model(&user).Update("last_seen", time.Now()).Error; err != nil {
		apierror.Send(c, http.StatusInternalServerError, "Internal Server Error")
		return
	}

	accessToken, err := middleware.CreateAccessToken(user)
	if err != nil {
		apierror.Send(c, http.StatusInternalServerError, "Failed to create token")
		return
	}
	refreshToken, err := middleware.CreateRefreshToken(user)
	if err != nil {
		apierror.Send(c, http.StatusInternalServerError, "Failed to create token")
		return
	}

	setRefreshCookie(c, refreshToken)
	c.JSON(http.StatusOK, gin.H{"username": user.Username, "token": accessToken})
}

func RefreshToken(c *gin.Context) {
	refreshToken, err := c.Cookie(refreshCookieName)
	if err != nil || refreshToken == "" {
		apierror.Send(c, http.StatusUnauthorized, "Invalid refresh token")
		return
	}

	claims, err := middleware.ParseToken(refreshToken)
	if err != nil || claims.Type != "refresh" {
		apierror.Send(c, http.StatusUnauthorized, "Invalid refresh token")
		return
	}
	user := middleware.FindTokenUser(claims)
	if user == nil {
		apierror.Send(c, http.StatusUnauthorized, "Invalid refresh token")
		return
	}

	token, err := middleware.CreateAccessToken(*user)
	if err != nil {
		apierror.Send(c, http.StatusInternalServerError, "Failed to create token")
		return
	}

	c.JSON(http.StatusOK, gin.H{"token": token})
}

func Logout(c *gin.Context) {
	clearRefreshCookie(c)
	c.Status(http.StatusNoContent)
}
