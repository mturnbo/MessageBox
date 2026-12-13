package models

import (
	"encoding/json"
	"fmt"
	"reflect"
	"strconv"
	"strings"
	"time"
)

// ID is a user or message id in a request body. Like the Node and Python APIs it accepts
// a JSON number (5) or a numeric string ("5"); null leaves it zero so binding:"required" fails
type ID uint

func (id *ID) UnmarshalJSON(data []byte) error {
	if string(data) == "null" {
		return nil
	}
	var text string
	if err := json.Unmarshal(data, &text); err != nil {
		text = string(data)
	}
	// Bit size 0 is the size of uint, so an id too large for it is an error instead of wrapping
	value, err := strconv.ParseUint(text, 10, 0)
	if err != nil {
		return &json.UnmarshalTypeError{Value: string(data), Type: reflect.TypeOf(uint(0))}
	}
	*id = ID(value)
	return nil
}

type User struct {
	ID            uint       `gorm:"primaryKey;autoIncrement"           json:"id"`
	Username      string     `gorm:"uniqueIndex;not null"               json:"username"`
	Email         string     `gorm:"uniqueIndex;not null"               json:"email"`
	PasswordHash  string     `gorm:"column:password_hash;not null"     json:"-"`
	FirstName     string     `gorm:"column:first_name;not null"        json:"firstName"`
	LastName      string     `gorm:"column:last_name;not null"         json:"lastName"`
	DeviceAddress *string    `gorm:"column:device_address"             json:"deviceAddress"`
	DateCreated   time.Time  `gorm:"column:created_at;autoCreateTime" json:"dateCreated"`
	LastLogin     *time.Time `gorm:"column:last_seen"                 json:"lastLogin"`
}

func (User) TableName() string { return "users" }

type Message struct {
	ID                 uint       `gorm:"primaryKey;autoIncrement"                  json:"id"`
	SenderID           *uint      `gorm:"column:sender_id;index"                    json:"senderId"`
	RecipientID        *uint      `gorm:"column:recipient_id;index"                 json:"recipientId"`
	Subject            *string    `                                                 json:"subject"`
	Body               *string    `                                                 json:"body"`
	SentAt             time.Time  `gorm:"column:sent_at;autoCreateTime"             json:"sentAt"`
	SenderAddress      *string    `gorm:"column:sender_address"                     json:"senderAddress"`
	ClientMessageID    *string    `gorm:"column:client_message_id;uniqueIndex"      json:"clientMessageId"`
	ReadAt             *time.Time `gorm:"column:read_at"                            json:"readAt"`
	ReaderAddress      *string    `gorm:"column:reader_address"                     json:"readerAddress"`
	DeletedBySender    *time.Time `gorm:"column:deleted_by_sender"                  json:"deletedBySender"`
	DeletedByRecipient *time.Time `gorm:"column:deleted_by_recipient"               json:"deletedByRecipient"`
}

func (Message) TableName() string { return "messages" }

// MessageJSON is a Message as clients see it. It has no MarshalJSON of its own, so handlers can
// embed it in a response and add fields such as threadId next to the message fields.
type MessageJSON Message

// JSON shows the idempotency key as the sender sent it, without the "<senderId>:" prefix it is
// stored with. Once the sender is deleted the key is hidden, since it only meant something to them.
func (m Message) JSON() MessageJSON {
	out := MessageJSON(m)
	if m.SenderID == nil {
		out.ClientMessageID = nil
		return out
	}
	if m.ClientMessageID != nil {
		key := strings.TrimPrefix(*m.ClientMessageID, fmt.Sprintf("%d:", *m.SenderID))
		out.ClientMessageID = &key
	}
	return out
}

func (m Message) MarshalJSON() ([]byte, error) {
	return json.Marshal(m.JSON())
}

// SentBy and ReceivedBy compare against the sender and recipient, which are null once that user is deleted
func (m Message) SentBy(userID uint) bool {
	return m.SenderID != nil && *m.SenderID == userID
}

func (m Message) ReceivedBy(userID uint) bool {
	return m.RecipientID != nil && *m.RecipientID == userID
}

type Thread struct {
	ID          uint      `gorm:"primaryKey;autoIncrement"                json:"id"`
	OriginMsg   uint      `gorm:"column:origin_msg;uniqueIndex;not null"  json:"originMsg"`
	DateCreated time.Time `gorm:"column:created_at;autoCreateTime"      json:"dateCreated"`
}

func (Thread) TableName() string { return "threads" }

type ThreadMessage struct {
	ThreadID uint `gorm:"column:thread_id;primaryKey" json:"threadId"`
	MsgID    uint `gorm:"column:msg_id;primaryKey"    json:"msgId"`
	ReplyTo  uint `gorm:"column:reply_to;primaryKey"  json:"replyTo"`
}

func (ThreadMessage) TableName() string { return "thread_messages" }
