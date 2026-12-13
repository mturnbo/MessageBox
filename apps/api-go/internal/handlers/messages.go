package handlers

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"

	"messagebox-api-go/internal/apierror"
	"messagebox-api-go/internal/database"
	"messagebox-api-go/internal/middleware"
	"messagebox-api-go/internal/models"

	"github.com/gin-gonic/gin"
	"gorm.io/gorm"
)

const (
	defaultMessagePageSize   = 10
	maxMessagePageSize       = 100
	maxClientMessageIDLength = 200
	autoKeyWindow            = 30 * time.Second
)

// listedMessage is a message in the inbox or sent list; a name is null once that user is deleted
type listedMessage struct {
	models.MessageJSON
	SenderName    *string `json:"senderName"`
	RecipientName *string `json:"recipientName"`
}

// messageResponse is what post and reply return, matching Node buildMessageResponse
type messageResponse struct {
	models.MessageJSON
	ThreadID            *uint `json:"threadId"`
	ReplyTo             *uint `json:"replyTo"`
	IdempotencyReplayed bool  `json:"idempotencyReplayed"`
}

// threadMessage is a message in a thread, with the message it replies to (null for the origin)
type threadMessage struct {
	models.MessageJSON
	ReplyTo *uint `json:"replyTo"`
}

// RequireOwnership has already checked that recipientId is the caller
func GetInbox(c *gin.Context) {
	page, limit := messagePage(c)
	inbox := database.DB.Model(&models.Message{}).
		Where("recipient_id = ? AND deleted_by_recipient IS NULL", callerID(c))

	var total, unreadTotal int64
	var msgs []models.Message
	if err := inbox.Session(&gorm.Session{}).Count(&total).Error; err != nil {
		apierror.Send(c, http.StatusInternalServerError, "Internal Server Error")
		return
	}
	// unreadTotal covers the whole inbox, not just this page, so clients can show an accurate badge
	if err := inbox.Session(&gorm.Session{}).Where("read_at IS NULL").Count(&unreadTotal).Error; err != nil {
		apierror.Send(c, http.StatusInternalServerError, "Internal Server Error")
		return
	}
	if err := inbox.Session(&gorm.Session{}).Order("sent_at DESC, id DESC").
		Limit(limit).Offset((page - 1) * limit).Find(&msgs).Error; err != nil {
		apierror.Send(c, http.StatusInternalServerError, "Internal Server Error")
		return
	}
	listed, err := withUserNames(msgs)
	if err != nil {
		apierror.Send(c, http.StatusInternalServerError, "Internal Server Error")
		return
	}
	c.JSON(http.StatusOK, gin.H{"messages": listed, "total": total, "unreadTotal": unreadTotal, "page": page, "limit": limit})
}

// RequireOwnership has already checked that senderId is the caller
func GetSent(c *gin.Context) {
	page, limit := messagePage(c)
	sent := database.DB.Model(&models.Message{}).
		Where("sender_id = ? AND deleted_by_sender IS NULL", callerID(c))

	var total int64
	var msgs []models.Message
	if err := sent.Session(&gorm.Session{}).Count(&total).Error; err != nil {
		apierror.Send(c, http.StatusInternalServerError, "Internal Server Error")
		return
	}
	if err := sent.Session(&gorm.Session{}).Order("sent_at DESC, id DESC").
		Limit(limit).Offset((page - 1) * limit).Find(&msgs).Error; err != nil {
		apierror.Send(c, http.StatusInternalServerError, "Internal Server Error")
		return
	}
	listed, err := withUserNames(msgs)
	if err != nil {
		apierror.Send(c, http.StatusInternalServerError, "Internal Server Error")
		return
	}
	c.JSON(http.StatusOK, gin.H{"messages": listed, "total": total, "page": page, "limit": limit})
}

// messagePage reads page and limit like Node: a bad limit uses the default, and it is capped at 100
func messagePage(c *gin.Context) (page, limit int) {
	page, _ = strconv.Atoi(c.Query("page"))
	limit, _ = strconv.Atoi(c.Query("limit"))
	if limit <= 0 {
		limit = defaultMessagePageSize
	}
	return max(page, 1), min(limit, maxMessagePageSize)
}

// withUserNames adds senderName and recipientName using one users query, so clients don't look up each user
func withUserNames(msgs []models.Message) ([]listedMessage, error) {
	var userIDs []uint
	for _, msg := range msgs {
		if msg.SenderID != nil {
			userIDs = append(userIDs, *msg.SenderID)
		}
		if msg.RecipientID != nil {
			userIDs = append(userIDs, *msg.RecipientID)
		}
	}
	var users []models.User
	if len(userIDs) > 0 {
		if err := database.DB.Where("id IN ?", userIDs).Find(&users).Error; err != nil {
			return nil, err
		}
	}
	names := map[uint]string{}
	for _, user := range users {
		names[user.ID] = displayName(user)
	}

	listed := make([]listedMessage, 0, len(msgs))
	for _, msg := range msgs {
		listed = append(listed, listedMessage{
			MessageJSON:   msg.JSON(),
			SenderName:    nameOf(names, msg.SenderID),
			RecipientName: nameOf(names, msg.RecipientID),
		})
	}
	return listed, nil
}

func displayName(user models.User) string {
	if fullName := strings.TrimSpace(user.FirstName + " " + user.LastName); fullName != "" {
		return fullName
	}
	return user.Username
}

func nameOf(names map[uint]string, userID *uint) *string {
	if userID == nil {
		return nil
	}
	name, found := names[*userID]
	if !found {
		return nil
	}
	return &name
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
	msgID, err := strconv.ParseUint(c.Param("id"), 10, 0)
	if err != nil {
		apierror.Send(c, http.StatusBadRequest, "Invalid id")
		return
	}
	msg, found := findPartyMessage(c, uint(msgID))
	if !found {
		return
	}

	thread, err := findThread(database.DB, msg.ID)
	if err != nil {
		apierror.Send(c, http.StatusInternalServerError, "Internal Server Error")
		return
	}
	if thread == nil {
		c.JSON(http.StatusOK, gin.H{"thread": nil, "messages": []threadMessage{{MessageJSON: msg.JSON()}}})
		return
	}

	var links []models.ThreadMessage
	if err := database.DB.Where("thread_id = ?", thread.ID).Find(&links).Error; err != nil {
		apierror.Send(c, http.StatusInternalServerError, "Internal Server Error")
		return
	}
	ids := []uint{thread.OriginMsg}
	replyTo := map[uint]uint{}
	for _, link := range links {
		ids = append(ids, link.MsgID)
		replyTo[link.MsgID] = link.ReplyTo
	}

	// A reply can go to anyone, so one thread can hold messages between different people.
	// The caller sees only those they sent or received and haven't deleted on their side.
	var msgs []models.Message
	caller := callerID(c)
	if err := database.DB.Where("id IN ?", ids).
		Where("((sender_id = ? AND deleted_by_sender IS NULL) OR (recipient_id = ? AND deleted_by_recipient IS NULL))", caller, caller).
		Order("sent_at ASC, id ASC").Find(&msgs).Error; err != nil {
		apierror.Send(c, http.StatusInternalServerError, "Internal Server Error")
		return
	}
	threadMessages := make([]threadMessage, 0, len(msgs))
	for _, threadMsg := range msgs {
		entry := threadMessage{MessageJSON: threadMsg.JSON()}
		if parentID, isReply := replyTo[threadMsg.ID]; isReply {
			entry.ReplyTo = &parentID
		}
		threadMessages = append(threadMessages, entry)
	}
	c.JSON(http.StatusOK, gin.H{"thread": thread, "messages": threadMessages})
}

// findThread returns the thread a message started or was added to, or nil when it has none
func findThread(db *gorm.DB, messageID uint) (*models.Thread, error) {
	var thread models.Thread
	result := db.Where("origin_msg = ?", messageID).Limit(1).Find(&thread)
	if result.Error != nil || result.RowsAffected > 0 {
		return &thread, result.Error
	}

	var link models.ThreadMessage
	result = db.Where("msg_id = ?", messageID).Limit(1).Find(&link)
	if result.Error != nil || result.RowsAffected == 0 {
		return nil, result.Error
	}
	if err := db.First(&thread, link.ThreadID).Error; err != nil {
		return nil, err
	}
	return &thread, nil
}

// Only these fields are read from the request; ids, timestamps and read/delete state stay server-controlled
type createMessageRequest struct {
	SenderID        models.ID `json:"senderId"        binding:"required"`
	RecipientID     models.ID `json:"recipientId"     binding:"required"`
	Subject         *string   `json:"subject"         binding:"omitempty,max=255"`
	Body            *string   `json:"body"            binding:"omitempty,max=10000"`
	SenderAddress   *string   `json:"senderAddress"   binding:"omitempty,max=255"`
	ClientMessageID *string   `json:"clientMessageId"`
}

func CreateMessage(c *gin.Context) {
	var req createMessageRequest
	if err := c.ShouldBindJSON(&req); err != nil {
		apierror.Validation(c, err)
		return
	}
	if !requireCaller(c, req.SenderID) || !requireRecipient(c, req.RecipientID) {
		return
	}

	fields := requestFields{
		SenderID: uint(req.SenderID), RecipientID: uint(req.RecipientID),
		Subject: req.Subject, Body: req.Body, SenderAddress: req.SenderAddress,
	}
	clientID, ok := resolveClientMessageID(c, req.ClientMessageID, fields)
	if !ok {
		return
	}

	msg := fields.message(clientID)
	// The unique index on client_message_id decides replays, so two concurrent requests can't both insert
	err := database.DB.Create(&msg).Error
	if errors.Is(err, gorm.ErrDuplicatedKey) {
		sendReplay(c, clientID, fields)
		return
	}
	if err != nil {
		apierror.Send(c, http.StatusInternalServerError, "Internal Server Error")
		return
	}
	c.JSON(http.StatusCreated, messageResponse{MessageJSON: msg.JSON()})
}

type replyRequest struct {
	ReplyToID       models.ID `json:"replyToId"       binding:"required"`
	SenderID        models.ID `json:"senderId"        binding:"required"`
	RecipientID     models.ID `json:"recipientId"     binding:"required"`
	Subject         *string   `json:"subject"         binding:"omitempty,max=255"`
	Body            *string   `json:"body"            binding:"omitempty,max=10000"`
	SenderAddress   *string   `json:"senderAddress"   binding:"omitempty,max=255"`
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
	if !requireRecipient(c, req.RecipientID) {
		return
	}

	fields := requestFields{
		ReplyToID: &replyToID, SenderID: uint(req.SenderID), RecipientID: uint(req.RecipientID),
		Subject: req.Subject, Body: req.Body, SenderAddress: req.SenderAddress,
	}
	clientID, ok := resolveClientMessageID(c, req.ClientMessageID, fields)
	if !ok {
		return
	}

	msg := fields.message(clientID)
	// The thread, reply and link are written together, so a failure leaves none of them
	var thread *models.Thread
	err := database.DB.Transaction(func(tx *gorm.DB) error {
		var err error
		// A reply to a reply joins the thread its parent is in
		thread, err = findThread(tx, replyToID)
		if err != nil {
			return err
		}
		if thread == nil {
			thread = &models.Thread{OriginMsg: replyToID}
			if err := tx.Create(thread).Error; err != nil {
				return err
			}
		}
		if err := tx.Create(&msg).Error; err != nil {
			return err
		}
		return tx.Create(&models.ThreadMessage{ThreadID: thread.ID, MsgID: msg.ID, ReplyTo: replyToID}).Error
	})
	if errors.Is(err, gorm.ErrDuplicatedKey) {
		sendReplay(c, clientID, fields)
		return
	}
	if err != nil {
		apierror.Send(c, http.StatusInternalServerError, "Internal Server Error")
		return
	}

	c.JSON(http.StatusCreated, messageResponse{MessageJSON: msg.JSON(), ThreadID: &thread.ID, ReplyTo: &replyToID})
}

// requireRecipient sends 400 unless the recipient exists; recipient_id is nullable, so the database won't check
func requireRecipient(c *gin.Context, recipientID models.ID) bool {
	var count int64
	if err := database.DB.Model(&models.User{}).Where("id = ?", uint(recipientID)).Count(&count).Error; err != nil {
		apierror.Send(c, http.StatusInternalServerError, "Internal Server Error")
		return false
	}
	if count == 0 {
		apierror.Send(c, http.StatusBadRequest, "Recipient not found")
		return false
	}
	return true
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
	// Keep the first read time and address; later views don't overwrite them
	if msg.ReadAt == nil {
		updates := map[string]any{"read_at": time.Now()}
		if req.ReaderAddress != nil {
			updates["reader_address"] = *req.ReaderAddress
		}
		if err := database.DB.Model(&msg).Updates(updates).Error; err != nil {
			apierror.Send(c, http.StatusInternalServerError, "Internal Server Error")
			return
		}
	}
	c.JSON(http.StatusOK, gin.H{"status": "Message read successfully"})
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
	status := ""
	if msg.SentBy(uint(req.DeletedBy)) {
		updates["deleted_by_sender"] = now
		status = "Message deleted successfully by sender"
	}
	if msg.ReceivedBy(uint(req.DeletedBy)) {
		updates["deleted_by_recipient"] = now
		status = "Message deleted successfully by recipient"
	}
	if err := database.DB.Model(&msg).Updates(updates).Error; err != nil {
		apierror.Send(c, http.StatusInternalServerError, "Internal Server Error")
		return
	}
	c.JSON(http.StatusOK, gin.H{"status": status})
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

// requestFields are the parts of a post or reply that make two requests the same request.
// The JSON field order matches the request hash in Node's message controller.
type requestFields struct {
	ReplyToID     *uint   `json:"replyToId"`
	SenderID      uint    `json:"senderId"`
	RecipientID   uint    `json:"recipientId"`
	Subject       *string `json:"subject"`
	Body          *string `json:"body"`
	SenderAddress *string `json:"senderAddress"`
}

func (f requestFields) hash() string {
	encoded, _ := json.Marshal(f)
	sum := sha256.Sum256(encoded)
	return hex.EncodeToString(sum[:])
}

// message builds the row to insert; ids, timestamps and read/delete state stay server-controlled
func (f requestFields) message(clientID string) models.Message {
	return models.Message{
		SenderID: new(f.SenderID), RecipientID: new(f.RecipientID),
		Subject: f.Subject, Body: f.Body,
		SenderAddress: f.SenderAddress, ClientMessageID: &clientID,
	}
}

// resolveClientMessageID returns the key a message is stored under, as Node and Python do.
// An explicit key (the Idempotency-Key header, else the body's clientMessageId) is stored as
// "<senderId>:<key>", so two users can use the same key. Without one, identical requests within
// 30 seconds share "auto:<hash of the request fields>:<window>", so a double-submit is deduplicated.
func resolveClientMessageID(c *gin.Context, bodyKey *string, fields requestFields) (string, bool) {
	key, source := c.GetHeader("Idempotency-Key"), "Idempotency-Key"
	if key == "" && bodyKey != nil {
		key, source = *bodyKey, "clientMessageId"
	}
	if key == "" {
		window := time.Now().UnixMilli() / autoKeyWindow.Milliseconds()
		return fmt.Sprintf("auto:%s:%d", fields.hash(), window), true
	}
	// client_message_id is VARCHAR(255); this leaves room for the sender prefix
	if utf8.RuneCountInString(key) > maxClientMessageIDLength {
		detail := fmt.Sprintf("%s: must be at most %d characters", source, maxClientMessageIDLength)
		apierror.Send(c, http.StatusBadRequest, "Validation error", detail)
		return "", false
	}
	return fmt.Sprintf("%d:%s", fields.SenderID, key), true
}

// sendReplay answers a request whose key is already stored: 200 with the original message when it
// is the same request, 409 when the key was reused for a different one
func sendReplay(c *gin.Context, clientID string, requested requestFields) {
	var existing models.Message
	result := database.DB.Where("client_message_id = ?", clientID).Limit(1).Find(&existing)
	if result.Error != nil {
		apierror.Send(c, http.StatusInternalServerError, "Internal Server Error")
		return
	}
	if result.RowsAffected == 0 {
		apierror.Send(c, http.StatusConflict, "Message request already processed but response could not be reconstructed")
		return
	}

	var link models.ThreadMessage
	linkResult := database.DB.Where("msg_id = ?", existing.ID).Limit(1).Find(&link)
	if linkResult.Error != nil {
		apierror.Send(c, http.StatusInternalServerError, "Internal Server Error")
		return
	}

	stored := requestFields{
		SenderID: valueOrZero(existing.SenderID), RecipientID: valueOrZero(existing.RecipientID),
		Subject: existing.Subject, Body: existing.Body, SenderAddress: existing.SenderAddress,
	}
	response := messageResponse{MessageJSON: existing.JSON(), IdempotencyReplayed: true}
	if linkResult.RowsAffected > 0 {
		stored.ReplyToID = &link.ReplyTo
		response.ThreadID = &link.ThreadID
		response.ReplyTo = &link.ReplyTo
	}
	if stored.hash() != requested.hash() {
		apierror.Send(c, http.StatusConflict, "clientMessageId reuse with different payload is not allowed")
		return
	}
	c.JSON(http.StatusOK, response)
}

func valueOrZero(id *uint) uint {
	if id == nil {
		return 0
	}
	return *id
}
