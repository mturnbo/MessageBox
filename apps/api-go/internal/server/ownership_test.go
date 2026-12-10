package server_test

import (
	"encoding/json"
	"fmt"
	"net/http"
	"testing"

	"messagebox-api-go/internal/models"
)

// party holds two users who exchanged a message and an outsider who did not
type party struct {
	alice, bob, carol models.User
	aliceToken        string
	bobToken          string
	carolToken        string
	message           models.Message
}

func newParty(s *testServer) party {
	s.t.Helper()
	p := party{
		alice: s.createUser("alice", "password123"),
		bob:   s.createUser("bob", "password123"),
		carol: s.createUser("carol", "password123"),
	}
	p.aliceToken = s.login("alice", "password123")
	p.bobToken = s.login("bob", "password123")
	p.carolToken = s.login("carol", "password123")
	p.message = models.Message{SenderID: new(p.alice.ID), RecipientID: new(p.bob.ID)}
	if err := s.db.Create(&p.message).Error; err != nil {
		s.t.Fatalf("create message failed: %v", err)
	}
	return p
}

func expectForbidden(t *testing.T, s *testServer, method, path string, body any, token string) {
	t.Helper()
	rec := s.request(method, path, body, bearer(token))
	expectStatus(t, rec, http.StatusForbidden)
	if errorBody(t, decode(t, rec))["message"] != "Forbidden" {
		t.Fatalf("unexpected body %s", rec.Body.String())
	}
}

func expectMessageNotFound(t *testing.T, s *testServer, method, path string, body any, token string) {
	t.Helper()
	rec := s.request(method, path, body, bearer(token))
	expectStatus(t, rec, http.StatusNotFound)
	if errorBody(t, decode(t, rec))["message"] != "Message not found" {
		t.Fatalf("unexpected body %s", rec.Body.String())
	}
}

func TestOwnershipRejectsAnotherUsersIDWith403(t *testing.T) {
	s := newTestServer(t)
	p := newParty(s)

	cases := map[string]struct {
		method, path string
		body         any
	}{
		"inbox":       {http.MethodGet, fmt.Sprintf("/v1/messages/inbox?recipientId=%d", p.bob.ID), nil},
		"sent":        {http.MethodGet, fmt.Sprintf("/v1/messages/sent?senderId=%d", p.bob.ID), nil},
		"post":        {http.MethodPost, "/v1/messages/post", map[string]any{"senderId": p.bob.ID, "recipientId": p.alice.ID, "body": "Hi"}},
		"reply":       {http.MethodPost, "/v1/messages/reply", map[string]any{"replyToId": p.message.ID, "senderId": p.bob.ID, "recipientId": p.alice.ID}},
		"delete msg":  {http.MethodPost, "/v1/messages/delete", map[string]any{"id": p.message.ID, "deletedBy": p.bob.ID}},
		"update user": {http.MethodPost, "/v1/users/update", map[string]any{"id": p.bob.ID, "userUpdate": map[string]string{"firstName": "X"}}},
		"delete user": {http.MethodDelete, fmt.Sprintf("/v1/users/delete/%d", p.bob.ID), nil},
	}
	for name, tc := range cases {
		t.Run(name, func(t *testing.T) {
			expectForbidden(t, s, tc.method, tc.path, tc.body, p.aliceToken)
		})
	}

	var bob models.User
	s.db.First(&bob, p.bob.ID)
	if bob.FirstName != "First" {
		t.Fatalf("bob was updated by alice: %+v", bob)
	}
}

func TestOwnershipRejectsAMissingOrNonNumericIDWith403(t *testing.T) {
	s := newTestServer(t)
	p := newParty(s)

	cases := map[string]struct {
		method, path string
		body         any
	}{
		"inbox without recipientId": {http.MethodGet, "/v1/messages/inbox", nil},
		"sent with a word":          {http.MethodGet, "/v1/messages/sent?senderId=alice", nil},
		"delete user with a word":   {http.MethodDelete, "/v1/users/delete/alice", nil},
	}
	for name, tc := range cases {
		t.Run(name, func(t *testing.T) {
			expectForbidden(t, s, tc.method, tc.path, tc.body, p.aliceToken)
		})
	}
}

// Body ids are checked after binding, so a missing one is a validation error like any other required field
func TestOwnershipRejectsAMissingBodyIDWith400(t *testing.T) {
	s := newTestServer(t)
	p := newParty(s)

	for name, body := range map[string]map[string]any{
		"without senderId":   {"recipientId": p.bob.ID},
		"with null senderId": {"senderId": nil, "recipientId": p.bob.ID},
	} {
		t.Run(name, func(t *testing.T) {
			rec := s.request(http.MethodPost, "/v1/messages/post", body, bearer(p.aliceToken))
			expectStatus(t, rec, http.StatusBadRequest)
		})
	}
}

func TestOwnershipAcceptsNumericStringIDs(t *testing.T) {
	s := newTestServer(t)
	p := newParty(s)
	alice := fmt.Sprint(p.alice.ID)
	bob := fmt.Sprint(p.bob.ID)

	post := s.request(http.MethodPost, "/v1/messages/post", map[string]any{
		"senderId": alice, "recipientId": bob, "body": "Hi",
	}, bearer(p.aliceToken))
	expectStatus(t, post, http.StatusCreated)

	reply := s.request(http.MethodPost, "/v1/messages/reply", map[string]any{
		"replyToId": fmt.Sprint(p.message.ID), "senderId": alice, "recipientId": bob, "body": "Again",
	}, bearer(p.aliceToken))
	expectStatus(t, reply, http.StatusCreated)

	update := s.request(http.MethodPost, "/v1/users/update", map[string]any{
		"id": alice, "userUpdate": map[string]string{"firstName": "Alicia"},
	}, bearer(p.aliceToken))
	expectStatus(t, update, http.StatusOK)

	read := s.request(http.MethodPost, "/v1/messages/read", map[string]any{"id": fmt.Sprint(p.message.ID)}, bearer(p.bobToken))
	expectStatus(t, read, http.StatusOK)

	del := s.request(http.MethodPost, "/v1/messages/delete", map[string]any{
		"id": fmt.Sprint(p.message.ID), "deletedBy": bob,
	}, bearer(p.bobToken))
	expectStatus(t, del, http.StatusOK)
}

func TestOwnersCanReachTheirOwnResources(t *testing.T) {
	s := newTestServer(t)
	p := newParty(s)

	inbox := s.request(http.MethodGet, fmt.Sprintf("/v1/messages/inbox?recipientId=%d", p.bob.ID), nil, bearer(p.bobToken))
	expectStatus(t, inbox, http.StatusOK)
	sent := s.request(http.MethodGet, fmt.Sprintf("/v1/messages/sent?senderId=%d", p.alice.ID), nil, bearer(p.aliceToken))
	expectStatus(t, sent, http.StatusOK)
	del := s.request(http.MethodDelete, fmt.Sprintf("/v1/users/delete/%d", p.carol.ID), nil, bearer(p.carolToken))
	expectStatus(t, del, http.StatusOK)
}

func TestNonPartiesGetMessageNotFound(t *testing.T) {
	s := newTestServer(t)
	p := newParty(s)
	id := p.message.ID

	cases := map[string]struct {
		method, path string
		body         any
	}{
		"get":    {http.MethodGet, fmt.Sprintf("/v1/messages/%d", id), nil},
		"thread": {http.MethodGet, fmt.Sprintf("/v1/messages/%d/thread", id), nil},
		"read":   {http.MethodPost, "/v1/messages/read", map[string]any{"id": id}},
		"delete": {http.MethodPost, "/v1/messages/delete", map[string]any{"id": id, "deletedBy": p.carol.ID}},
		"reply":  {http.MethodPost, "/v1/messages/reply", map[string]any{"replyToId": id, "senderId": p.carol.ID, "recipientId": p.alice.ID}},
	}
	for name, tc := range cases {
		t.Run(name, func(t *testing.T) {
			expectMessageNotFound(t, s, tc.method, tc.path, tc.body, p.carolToken)
		})
	}

	var msg models.Message
	s.db.First(&msg, id)
	if msg.ReadAt != nil || msg.DeletedBySender != nil || msg.DeletedByRecipient != nil {
		t.Fatalf("an outsider changed the message: %+v", msg)
	}
	var replies int64
	s.db.Model(&models.Message{}).Where("sender_id = ?", p.carol.ID).Count(&replies)
	if replies != 0 {
		t.Fatalf("an outsider replied to the message")
	}
}

func TestMissingMessagesLookTheSameAsOtherPeoplesMessages(t *testing.T) {
	s := newTestServer(t)
	p := newParty(s)

	expectMessageNotFound(t, s, http.MethodGet, "/v1/messages/99999", nil, p.aliceToken)
	expectMessageNotFound(t, s, http.MethodGet, "/v1/messages/99999/thread", nil, p.aliceToken)
	expectMessageNotFound(t, s, http.MethodPost, "/v1/messages/read", map[string]any{"id": 99999}, p.aliceToken)
	expectMessageNotFound(t, s, http.MethodPost, "/v1/messages/delete", map[string]any{"id": 99999, "deletedBy": p.alice.ID}, p.aliceToken)
	expectMessageNotFound(t, s, http.MethodPost, "/v1/messages/reply", map[string]any{
		"replyToId": 99999, "senderId": p.alice.ID, "recipientId": p.bob.ID,
	}, p.aliceToken)
}

func TestBothPartiesCanGetTheMessageAndThread(t *testing.T) {
	s := newTestServer(t)
	p := newParty(s)

	parties := map[string]struct {
		token  string
		userID uint
	}{
		"sender":    {p.aliceToken, p.alice.ID},
		"recipient": {p.bobToken, p.bob.ID},
	}
	for name, caller := range parties {
		t.Run(name, func(t *testing.T) {
			msg := s.request(http.MethodGet, fmt.Sprintf("/v1/messages/%d", p.message.ID), nil, bearer(caller.token))
			expectStatus(t, msg, http.StatusOK)
			reply := s.request(http.MethodPost, "/v1/messages/reply", map[string]any{
				"replyToId": p.message.ID, "senderId": caller.userID, "recipientId": p.alice.ID, "body": name,
			}, bearer(caller.token))
			expectStatus(t, reply, http.StatusCreated)
			thread := s.request(http.MethodGet, fmt.Sprintf("/v1/messages/%d/thread", p.message.ID), nil, bearer(caller.token))
			expectStatus(t, thread, http.StatusOK)
		})
	}
}

func TestOnlyTheRecipientCanMarkAMessageRead(t *testing.T) {
	s := newTestServer(t)
	p := newParty(s)

	expectForbidden(t, s, http.MethodPost, "/v1/messages/read", map[string]any{"id": p.message.ID}, p.aliceToken)

	rec := s.request(http.MethodPost, "/v1/messages/read", map[string]any{"id": p.message.ID}, bearer(p.bobToken))
	expectStatus(t, rec, http.StatusOK)
	var msg models.Message
	s.db.First(&msg, p.message.ID)
	if msg.ReadAt == nil {
		t.Fatal("read_at was not set for the recipient")
	}
}

func TestDeleteSetsOnlyTheCallersSide(t *testing.T) {
	s := newTestServer(t)
	p := newParty(s)

	rec := s.request(http.MethodPost, "/v1/messages/delete", map[string]any{"id": p.message.ID, "deletedBy": p.bob.ID}, bearer(p.bobToken))
	expectStatus(t, rec, http.StatusOK)

	var msg models.Message
	s.db.First(&msg, p.message.ID)
	if msg.DeletedByRecipient == nil || msg.DeletedBySender != nil {
		t.Fatalf("recipient delete set the wrong side: %+v", msg)
	}
}

func TestDeletingAMessageToYourselfDeletesBothSides(t *testing.T) {
	s := newTestServer(t)
	p := newParty(s)
	self := models.Message{SenderID: new(p.alice.ID), RecipientID: new(p.alice.ID)}
	s.db.Create(&self)

	rec := s.request(http.MethodPost, "/v1/messages/delete", map[string]any{"id": self.ID, "deletedBy": p.alice.ID}, bearer(p.aliceToken))
	expectStatus(t, rec, http.StatusOK)

	var msg models.Message
	s.db.First(&msg, self.ID)
	if msg.DeletedBySender == nil || msg.DeletedByRecipient == nil {
		t.Fatalf("self-addressed delete must set both sides: %+v", msg)
	}
}

// Go binds JSON keys case-insensitively with the last one winning, so a later, differently cased
// key must not slip another user's id past the ownership check
func TestOwnershipChecksTheIDTheHandlerBinds(t *testing.T) {
	s := newTestServer(t)
	p := newParty(s)
	alice, bob, carol, msg := p.alice.ID, p.bob.ID, p.carol.ID, p.message.ID

	cases := map[string]struct {
		path string
		body string
	}{
		"post":        {"/v1/messages/post", fmt.Sprintf(`{"senderId":%d,"recipientId":%d,"SenderId":%d}`, alice, carol, bob)},
		"reply":       {"/v1/messages/reply", fmt.Sprintf(`{"replyToId":%d,"senderId":%d,"recipientId":%d,"SENDERID":%d}`, msg, alice, carol, bob)},
		"delete msg":  {"/v1/messages/delete", fmt.Sprintf(`{"id":%d,"deletedBy":%d,"DeletedBy":%d}`, msg, alice, bob)},
		"update user": {"/v1/users/update", fmt.Sprintf(`{"id":%d,"userUpdate":{"firstName":"X"},"ID":%d}`, alice, bob)},
	}
	for name, tc := range cases {
		t.Run(name, func(t *testing.T) {
			expectForbidden(t, s, http.MethodPost, tc.path, json.RawMessage(tc.body), p.aliceToken)
		})
	}

	var sent int64
	s.db.Model(&models.Message{}).Where("sender_id = ?", bob).Count(&sent)
	var stored models.Message
	s.db.First(&stored, msg)
	var bobUser models.User
	s.db.First(&bobUser, bob)
	if sent != 0 || stored.DeletedByRecipient != nil || bobUser.FirstName != "First" {
		t.Fatalf("alice acted as bob: sent %d, message %+v, bob %+v", sent, stored, bobUser)
	}
}
