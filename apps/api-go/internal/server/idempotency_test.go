package server_test

import (
	"errors"
	"fmt"
	"net/http"
	"strings"
	"testing"
	"time"

	"messagebox-api-go/internal/models"

	"gorm.io/gorm"
)

// awayFromWindowEdge waits out the last second of a 30-second window, so two requests sent
// back to back fall in the same automatic-key window
func awayFromWindowEdge() {
	if time.Now().UnixMilli()%30000 > 29000 {
		time.Sleep(1100 * time.Millisecond)
	}
}

func storedKey(t *testing.T, s *testServer, id any) string {
	t.Helper()
	var msg models.Message
	if err := s.db.First(&msg, uint(id.(float64))).Error; err != nil {
		t.Fatalf("load message failed: %v", err)
	}
	return *msg.ClientMessageID
}

func expectConflict(t *testing.T, s *testServer, path string, body any, headers map[string]string, message string) {
	t.Helper()
	rec := s.request(http.MethodPost, path, body, headers)
	expectStatus(t, rec, http.StatusConflict)
	if errorBody(t, decode(t, rec))["message"] != message {
		t.Fatalf("unexpected body %s", rec.Body.String())
	}
}

func withHeader(token, key string) map[string]string {
	headers := bearer(token)
	headers["Idempotency-Key"] = key
	return headers
}

func TestTwoUsersCanUseTheSameKey(t *testing.T) {
	s := newTestServer(t)
	conv := newConversation(s)

	fromAlice := conv.post(conv.aliceToken, map[string]any{"senderId": conv.alice.ID, "recipientId": conv.bob.ID, "body": "a", "clientMessageId": "k"})
	fromBob := conv.post(conv.bobToken, map[string]any{"senderId": conv.bob.ID, "recipientId": conv.alice.ID, "body": "b", "clientMessageId": "k"})

	if fromAlice["id"] == fromBob["id"] || fromBob["idempotencyReplayed"] != false {
		t.Fatalf("bob's key collided with alice's: %v", fromBob)
	}
	if fromAlice["clientMessageId"] != "k" || fromBob["clientMessageId"] != "k" {
		t.Fatalf("responses must show the key without the sender prefix: %v, %v", fromAlice, fromBob)
	}
	if got := storedKey(t, s, fromAlice["id"]); got != fmt.Sprintf("%d:k", conv.alice.ID) {
		t.Fatalf("stored key = %q, want it scoped to the sender", got)
	}

	get := s.request(http.MethodGet, fmt.Sprintf("/v1/messages/%v", fromBob["id"]), nil, bearer(conv.bobToken))
	expectStatus(t, get, http.StatusOK)
	if decode(t, get)["clientMessageId"] != "k" {
		t.Fatalf("GET must show the unscoped key: %s", get.Body.String())
	}
}

func TestHeaderAndBodyKeysReplayOnPostAndReply(t *testing.T) {
	s := newTestServer(t)
	conv := newConversation(s)
	parent := conv.seed(conv.bob, conv.alice, 1)
	post := map[string]any{"senderId": conv.alice.ID, "recipientId": conv.bob.ID, "body": "hi"}
	reply := map[string]any{"replyToId": parent.ID, "senderId": conv.alice.ID, "recipientId": conv.bob.ID, "body": "re"}

	cases := map[string]struct {
		path    string
		body    map[string]any
		headers map[string]string
	}{
		"post header":  {"/v1/messages/post", post, withHeader(conv.aliceToken, "post-header")},
		"post body":    {"/v1/messages/post", withKey(post, "post-body"), bearer(conv.aliceToken)},
		"reply header": {"/v1/messages/reply", reply, withHeader(conv.aliceToken, "reply-header")},
		"reply body":   {"/v1/messages/reply", withKey(reply, "reply-body"), bearer(conv.aliceToken)},
	}
	for name, tc := range cases {
		t.Run(name, func(t *testing.T) {
			first := s.request(http.MethodPost, tc.path, tc.body, tc.headers)
			expectStatus(t, first, http.StatusCreated)
			second := s.request(http.MethodPost, tc.path, tc.body, tc.headers)
			expectStatus(t, second, http.StatusOK)
			replayed := decode(t, second)
			if replayed["id"] != decode(t, first)["id"] || replayed["idempotencyReplayed"] != true {
				t.Fatalf("unexpected replay %s", second.Body.String())
			}
		})
	}
}

func withKey(body map[string]any, key string) map[string]any {
	keyed := map[string]any{"clientMessageId": key}
	for field, value := range body {
		keyed[field] = value
	}
	return keyed
}

func TestTheHeaderKeyTakesPrecedenceOverTheBodyKey(t *testing.T) {
	s := newTestServer(t)
	conv := newConversation(s)
	body := map[string]any{"senderId": conv.alice.ID, "recipientId": conv.bob.ID, "body": "hi"}

	first := s.request(http.MethodPost, "/v1/messages/post", withKey(body, "body-1"), withHeader(conv.aliceToken, "header"))
	expectStatus(t, first, http.StatusCreated)
	second := s.request(http.MethodPost, "/v1/messages/post", withKey(body, "body-2"), withHeader(conv.aliceToken, "header"))

	expectStatus(t, second, http.StatusOK)
	if decode(t, second)["clientMessageId"] != "header" {
		t.Fatalf("unexpected body %s", second.Body.String())
	}
}

func TestReusingAKeyWithADifferentPayloadReturns409(t *testing.T) {
	s := newTestServer(t)
	conv := newConversation(s)
	parent := conv.seed(conv.bob, conv.alice, 2)
	other := conv.seed(conv.bob, conv.alice, 1)
	const reuse = "clientMessageId reuse with different payload is not allowed"

	conv.post(conv.aliceToken, map[string]any{"senderId": conv.alice.ID, "recipientId": conv.bob.ID, "body": "one", "clientMessageId": "p"})
	expectConflict(t, s, "/v1/messages/post",
		map[string]any{"senderId": conv.alice.ID, "recipientId": conv.bob.ID, "body": "two", "clientMessageId": "p"},
		bearer(conv.aliceToken), reuse)

	conv.reply(conv.aliceToken, map[string]any{"replyToId": parent.ID, "senderId": conv.alice.ID, "recipientId": conv.bob.ID, "body": "re", "clientMessageId": "r"})
	expectConflict(t, s, "/v1/messages/reply",
		map[string]any{"replyToId": other.ID, "senderId": conv.alice.ID, "recipientId": conv.bob.ID, "body": "re", "clientMessageId": "r"},
		bearer(conv.aliceToken), reuse)

	// A post key reused on a reply differs by replyToId
	expectConflict(t, s, "/v1/messages/reply",
		map[string]any{"replyToId": parent.ID, "senderId": conv.alice.ID, "recipientId": conv.bob.ID, "body": "one", "clientMessageId": "p"},
		bearer(conv.aliceToken), reuse)

	var count int64
	s.db.Model(&models.Message{}).Count(&count)
	if count != 4 {
		t.Fatalf("a conflicting request stored a message: %d messages", count)
	}
}

func TestKeysOver200CharactersReturn400(t *testing.T) {
	s := newTestServer(t)
	conv := newConversation(s)
	body := map[string]any{"senderId": conv.alice.ID, "recipientId": conv.bob.ID, "body": "hi"}
	long := strings.Repeat("k", 201)

	header := s.request(http.MethodPost, "/v1/messages/post", body, withHeader(conv.aliceToken, long))
	expectStatus(t, header, http.StatusBadRequest)
	expectValidationDetail(t, decode(t, header), "Idempotency-Key: must be at most 200 characters")

	inBody := s.request(http.MethodPost, "/v1/messages/post", withKey(body, long), bearer(conv.aliceToken))
	expectStatus(t, inBody, http.StatusBadRequest)
	expectValidationDetail(t, decode(t, inBody), "clientMessageId: must be at most 200 characters")

	conv.post(conv.aliceToken, withKey(body, strings.Repeat("é", 200)))
}

func TestIdenticalRequestsWithoutAKeyAreDeduplicated(t *testing.T) {
	s := newTestServer(t)
	conv := newConversation(s)
	parent := conv.seed(conv.bob, conv.alice, 1)

	cases := map[string]struct {
		path string
		body map[string]any
	}{
		"post":  {"/v1/messages/post", map[string]any{"senderId": conv.alice.ID, "recipientId": conv.bob.ID, "body": "double"}},
		"reply": {"/v1/messages/reply", map[string]any{"replyToId": parent.ID, "senderId": conv.alice.ID, "recipientId": conv.bob.ID, "body": "double"}},
	}
	for name, tc := range cases {
		t.Run(name, func(t *testing.T) {
			awayFromWindowEdge()
			first := s.request(http.MethodPost, tc.path, tc.body, bearer(conv.aliceToken))
			expectStatus(t, first, http.StatusCreated)
			second := s.request(http.MethodPost, tc.path, tc.body, bearer(conv.aliceToken))
			expectStatus(t, second, http.StatusOK)
			if decode(t, second)["id"] != decode(t, first)["id"] {
				t.Fatalf("a double-submit created two messages")
			}
			key := decode(t, first)["clientMessageId"].(string)
			if !strings.HasPrefix(key, "auto:") || len(strings.Split(key, ":")) != 3 {
				t.Fatalf("automatic key %q is not auto:<hash>:<window>", key)
			}

			// An empty key counts as no key, so a changed body gets its own automatic key
			changed := withKey(tc.body, "")
			changed["body"] = "different"
			expectStatus(t, s.request(http.MethodPost, tc.path, changed, bearer(conv.aliceToken)), http.StatusCreated)
		})
	}
}

func TestAnIdenticalRequestInALaterWindowIsNotDeduplicated(t *testing.T) {
	s := newTestServer(t)
	conv := newConversation(s)
	body := map[string]any{"senderId": conv.alice.ID, "recipientId": conv.bob.ID, "body": "again"}
	first := conv.post(conv.aliceToken, body)

	// Move the stored key back one 30-second window, as if the first request were sent earlier
	key := storedKey(t, s, first["id"])
	parts := strings.Split(key, ":")
	var window int64
	fmt.Sscan(parts[2], &window)
	earlier := fmt.Sprintf("auto:%s:%d", parts[1], window-1)
	s.db.Model(&models.Message{}).Where("id = ?", first["id"]).Update("client_message_id", earlier)

	second := conv.post(conv.aliceToken, body)
	if second["id"] == first["id"] {
		t.Fatal("a request from a later window was deduplicated")
	}
}

func TestAConflictWithNoMatchingRowReturns409(t *testing.T) {
	s := newTestServer(t)
	conv := newConversation(s)
	// The unique index rejects the insert, but the row is gone by the time the handler looks it up
	err := s.db.Callback().Create().Before("gorm:create").Register("fake_duplicate", func(db *gorm.DB) {
		if db.Statement.Table == "messages" {
			db.AddError(gorm.ErrDuplicatedKey)
		}
	})
	if err != nil {
		t.Fatalf("register callback failed: %v", err)
	}

	expectConflict(t, s, "/v1/messages/post",
		map[string]any{"senderId": conv.alice.ID, "recipientId": conv.bob.ID, "body": "lost", "clientMessageId": "gone"},
		bearer(conv.aliceToken), "Message request already processed but response could not be reconstructed")
}

func TestOtherInsertErrorsStillReturn500(t *testing.T) {
	s := newTestServer(t)
	conv := newConversation(s)
	err := s.db.Callback().Create().Before("gorm:create").Register("fail_insert", func(db *gorm.DB) {
		if db.Statement.Table == "messages" {
			db.AddError(errors.New("disk full"))
		}
	})
	if err != nil {
		t.Fatalf("register callback failed: %v", err)
	}

	rec := s.request(http.MethodPost, "/v1/messages/post",
		map[string]any{"senderId": conv.alice.ID, "recipientId": conv.bob.ID, "body": "x"}, bearer(conv.aliceToken))

	expectStatus(t, rec, http.StatusInternalServerError)
}
