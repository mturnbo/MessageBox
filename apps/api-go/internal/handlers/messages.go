package handlers

import (
	"net/http"
	"strconv"
	"time"

	"messagebox-api-go/internal/apierror"
	"messagebox-api-go/internal/database"
	"messagebox-api-go/internal/middleware"
	"messagebox-api-go/internal/models"

	"github.com/gin-gonic/gin"
	"github.com/google/uuid"
)

func GetInbox(c *gin.Context) {
	recipientID, _ := strconv.Atoi(c.Query("recipientId"))
	page, _ := strconv.Atoi(c.DefaultQuery("page", "1"))
	limit, _ := strconv.Atoi(c.DefaultQuery("limit", "10"))
	if recipientID == 0 {
		apierror.Send(c, http.StatusBadRequest, "recipientId is required")
		return
	}

	var msgs []models.Message
	var total int64
	base := database.DB.Model(&models.Message{}).
		Where("recipient_id = ? AND deleted_by_recipient IS NULL", recipientID)
	base.Count(&total)
	base.Order("sent_at DESC").Limit(limit).Offset((page - 1) * limit).Find(&msgs)

	c.JSON(http.StatusOK, gin.H{"messages": msgs, "total": total, "page": page, "limit": limit})
}

func GetSent(c *gin.Context) {
	senderID, _ := strconv.Atoi(c.Query("senderId"))
	page, _ := strconv.Atoi(c.DefaultQuery("page", "1"))
	limit, _ := strconv.Atoi(c.DefaultQuery("limit", "10"))
	if senderID == 0 {
		apierror.Send(c, http.StatusBadRequest, "senderId is required")
		return
	}

	var msgs []models.Message
	var total int64
	base := database.DB.Model(&models.Message{}).
		Where("sender_id = ? AND deleted_by_sender IS NULL", senderID)
	base.Count(&total)
	base.Order("sent_at DESC").Limit(limit).Offset((page - 1) * limit).Find(&msgs)

	c.JSON(http.StatusOK, gin.H{"messages": msgs, "total": total, "page": page, "limit": limit})
}

func GetMessage(c *gin.Context) {
	msgID, err := strconv.ParseUint(c.Param("id"), 10, 0)
	if err != nil {
		apierror.Send(c, http.StatusBadRequest, "Invalid id")
		return
	}
	msg, found := findPartyMessage(c, uint(msgID))
	if !found {
		return
	}
	c.JSON(http.StatusOK, msg)
}

func GetThread(c *gin.Context) {
	originID, err := strconv.ParseUint(c.Param("id"), 10, 0)
	if err != nil {
		apierror.Send(c, http.StatusBadRequest, "Invalid id")
		return
	}
	if _, found := findPartyMessage(c, uint(originID)); !found {
		return
	}
	var thread models.Thread
	if err := database.DB.Where("origin_msg = ?", originID).First(&thread).Error; err != nil {
		apierror.Send(c, http.StatusNotFound, "Thread not found")
		return
	}

	var links []models.ThreadMessage
	database.DB.Where("thread_id = ?", thread.ID).Find(&links)

	ids := []uint{thread.OriginMsg}
	for _, l := range links {
		ids = append(ids, l.MsgID)
	}

	var msgs []models.Message
	database.DB.Where("id IN ?", ids).Order("sent_at ASC").Find(&msgs)
	c.JSON(http.StatusOK, gin.H{"threadId": thread.ID, "messages": msgs})
}

type createMessageRequest struct {
	SenderID        models.ID `json:"senderId"        binding:"required"`
	RecipientID     models.ID `json:"recipientId"     binding:"required"`
	Subject         *string   `json:"subject"`
	Body            *string   `json:"body"`
	SenderAddress   *string   `json:"senderAddress"`
	ClientMessageID *string   `json:"clientMessageId"`
}

func CreateMessage(c *gin.Context) {
	var req createMessageRequest
	if err := c.ShouldBindJSON(&req); err != nil {
		apierror.Validation(c, err)
		return
	}
	if !requireCaller(c, req.SenderID) {
		return
	}

	clientID := resolveClientID(req.ClientMessageID, c.GetHeader("Idempotency-Key"))

	var existing models.Message
	if err := database.DB.Where("client_message_id = ?", clientID).First(&existing).Error; err == nil {
		c.JSON(http.StatusOK, gin.H{"message": existing, "idempotencyReplayed": true})
		return
	}

	msg := models.Message{
		SenderID: new(uint(req.SenderID)), RecipientID: new(uint(req.RecipientID)),
		Subject: req.Subject, Body: req.Body,
		SenderAddress: req.SenderAddress, ClientMessageID: &clientID,
	}
	if err := database.DB.Create(&msg).Error; err != nil {
		apierror.Send(c, http.StatusInternalServerError, "Internal Server Error")
		return
	}
	c.JSON(http.StatusCreated, gin.H{"message": msg, "idempotencyReplayed": false})
}

type replyRequest struct {
	ReplyToID       models.ID `json:"replyToId"       binding:"required"`
	SenderID        models.ID `json:"senderId"        binding:"required"`
	RecipientID     models.ID `json:"recipientId"     binding:"required"`
	Subject         *string   `json:"subject"`
	Body            *string   `json:"body"`
	SenderAddress   *string   `json:"senderAddress"`
	ClientMessageID *string   `json:"clientMessageId"`
}

func ReplyToMessage(c *gin.Context) {
	var req replyRequest
	if err := c.ShouldBindJSON(&req); err != nil {
		apierror.Validation(c, err)
		return
	}
	if !requireCaller(c, req.SenderID) {
		return
	}

	replyToID := uint(req.ReplyToID)
	if _, found := findPartyMessage(c, replyToID); !found {
		return
	}

	clientID := resolveClientID(req.ClientMessageID, "")

	var existing models.Message
	if err := database.DB.Where("client_message_id = ?", clientID).First(&existing).Error; err == nil {
		c.JSON(http.StatusOK, gin.H{"message": existing, "idempotencyReplayed": true})
		return
	}

	msg := models.Message{
		SenderID: new(uint(req.SenderID)), RecipientID: new(uint(req.RecipientID)),
		Subject: req.Subject, Body: req.Body,
		SenderAddress: req.SenderAddress, ClientMessageID: &clientID,
	}
	if err := database.DB.Create(&msg).Error; err != nil {
		apierror.Send(c, http.StatusInternalServerError, "Internal Server Error")
		return
	}

	var thread models.Thread
	if err := database.DB.Where("origin_msg = ?", replyToID).First(&thread).Error; err != nil {
		thread = models.Thread{OriginMsg: replyToID}
		database.DB.Create(&thread)
	}
	database.DB.Create(&models.ThreadMessage{
		ThreadID: thread.ID,
		MsgID:    msg.ID,
		ReplyTo:  replyToID,
	})

	c.JSON(http.StatusCreated, gin.H{
		"message":             msg,
		"threadId":            thread.ID,
		"replyTo":             replyToID,
		"idempotencyReplayed": false,
	})
}

type readMessageRequest struct {
	ID            models.ID `json:"id" binding:"required"`
	ReaderAddress *string   `json:"readerAddress"`
}

func ReadMessage(c *gin.Context) {
	var req readMessageRequest
	if err := c.ShouldBindJSON(&req); err != nil {
		apierror.Validation(c, err)
		return
	}
	msg, found := findPartyMessage(c, uint(req.ID))
	if !found {
		return
	}
	// The sender already knows the message exists, but only the recipient can mark it read
	if !msg.ReceivedBy(callerID(c)) {
		apierror.Send(c, http.StatusForbidden, "Forbidden")
		return
	}
	updates := map[string]any{"read_at": time.Now()}
	if req.ReaderAddress != nil {
		updates["reader_address"] = *req.ReaderAddress
	}
	database.DB.Model(&msg).Updates(updates)
	c.JSON(http.StatusOK, msg)
}

type deleteMessageRequest struct {
	ID        models.ID `json:"id"        binding:"required"`
	DeletedBy models.ID `json:"deletedBy" binding:"required"`
}

func DeleteMessage(c *gin.Context) {
	var req deleteMessageRequest
	if err := c.ShouldBindJSON(&req); err != nil {
		apierror.Validation(c, err)
		return
	}
	if !requireCaller(c, req.DeletedBy) {
		return
	}
	msg, found := findPartyMessage(c, uint(req.ID))
	if !found {
		return
	}
	// A message sent to yourself is deleted on both sides, with one save
	now := time.Now()
	updates := map[string]any{}
	if msg.SentBy(uint(req.DeletedBy)) {
		updates["deleted_by_sender"] = now
	}
	if msg.ReceivedBy(uint(req.DeletedBy)) {
		updates["deleted_by_recipient"] = now
	}
	database.DB.Model(&msg).Updates(updates)
	c.JSON(http.StatusOK, msg)
}

func callerID(c *gin.Context) uint {
	return c.GetUint(middleware.UserIDKey)
}

// requireCaller sends 403 unless the id bound from the body is the caller's, like Node requireOwnership.
// It runs on the bound value, not a separate parse, because Go matches JSON keys case-insensitively.
func requireCaller(c *gin.Context, id models.ID) bool {
	if uint(id) != callerID(c) {
		apierror.Send(c, http.StatusForbidden, "Forbidden")
		return false
	}
	return true
}

// findPartyMessage loads a message the caller sent or received. Anyone else gets the same
// 404 as for a missing id, so message ids can't be probed.
func findPartyMessage(c *gin.Context, id uint) (models.Message, bool) {
	var msg models.Message
	err := database.DB.First(&msg, id).Error
	if err != nil || (!msg.SentBy(callerID(c)) && !msg.ReceivedBy(callerID(c))) {
		apierror.Send(c, http.StatusNotFound, "Message not found")
		return models.Message{}, false
	}
	return msg, true
}

func resolveClientID(bodyKey *string, header string) string {
	if bodyKey != nil && *bodyKey != "" {
		return *bodyKey
	}
	if header != "" {
		return header
	}
	return uuid.NewString()
}
