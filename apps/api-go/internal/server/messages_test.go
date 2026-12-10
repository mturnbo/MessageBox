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

// conversation is alice and bob with tokens, for the message route tests
type conversation struct {
	s          *testServer
	alice, bob models.User
	aliceToken string
	bobToken   string
}

func newConversation(s *testServer) conversation {
	s.t.Helper()
	conv := conversation{s: s, alice: s.createUser("alice", "password123"), bob: s.createUser("bob", "password123")}
	conv.aliceToken = s.login("alice", "password123")
	conv.bobToken = s.login("bob", "password123")
	return conv
}

// seed stores a message directly, sent at a fixed offset so ordering is deterministic
func (conv conversation) seed(from, to models.User, minutesAgo int) models.Message {
	conv.s.t.Helper()
	key := fmt.Sprintf("seed-%d-%d-%d", from.ID, to.ID, minutesAgo)
	msg := models.Message{
		SenderID: new(from.ID), RecipientID: new(to.ID), Body: new("hi"), ClientMessageID: &key,
		SentAt: time.Now().Add(-time.Duration(minutesAgo) * time.Minute),
	}
	if err := conv.s.db.Create(&msg).Error; err != nil {
		conv.s.t.Fatalf("seed message failed: %v", err)
	}
	return msg
}

func (conv conversation) post(token string, body map[string]any) map[string]any {
	conv.s.t.Helper()
	rec := conv.s.request(http.MethodPost, "/v1/messages/post", body, bearer(token))
	expectStatus(conv.s.t, rec, http.StatusCreated)
	return decode(conv.s.t, rec)
}

func (conv conversation) reply(token string, body map[string]any) map[string]any {
	conv.s.t.Helper()
	rec := conv.s.request(http.MethodPost, "/v1/messages/reply", body, bearer(token))
	expectStatus(conv.s.t, rec, http.StatusCreated)
	return decode(conv.s.t, rec)
}

func messagesOf(t *testing.T, body map[string]any) []map[string]any {
	t.Helper()
	raw, ok := body["messages"].([]any)
	if !ok {
		t.Fatalf("no messages array in %v", body)
	}
	list := make([]map[string]any, len(raw))
	for i, item := range raw {
		list[i] = item.(map[string]any)
	}
	return list
}

func TestInboxReturnsNamesTotalsAndNewestFirst(t *testing.T) {
	s := newTestServer(t)
	conv := newConversation(s)
	conv.seed(conv.alice, conv.bob, 30)
	newer := conv.seed(conv.alice, conv.bob, 10)
	read := conv.seed(conv.alice, conv.bob, 20)
	s.db.Model(&read).Update("read_at", time.Now())
	hidden := conv.seed(conv.alice, conv.bob, 5)
	s.db.Model(&hidden).Update("deleted_by_recipient", time.Now())

	rec := s.request(http.MethodGet, fmt.Sprintf("/v1/messages/inbox?recipientId=%d&limit=2", conv.bob.ID), nil, bearer(conv.bobToken))

	expectStatus(t, rec, http.StatusOK)
	body := decode(t, rec)
	if body["total"] != float64(3) || body["unreadTotal"] != float64(2) || body["page"] != float64(1) || body["limit"] != float64(2) {
		t.Fatalf("unexpected totals %s", rec.Body.String())
	}
	got := messagesOf(t, body)
	if len(got) != 2 || got[0]["id"] != float64(newer.ID) || got[1]["id"] != float64(read.ID) {
		t.Fatalf("page is not newest first: %s", rec.Body.String())
	}
	if got[0]["senderName"] != "First Last" || got[0]["recipientName"] != "First Last" {
		t.Fatalf("missing names: %v", got[0])
	}
}

func TestSentHasNamesButNoUnreadTotal(t *testing.T) {
	s := newTestServer(t)
	conv := newConversation(s)
	conv.seed(conv.alice, conv.bob, 1)
	s.db.Model(&conv.bob).Updates(map[string]any{"first_name": "", "last_name": ""})

	rec := s.request(http.MethodGet, fmt.Sprintf("/v1/messages/sent?senderId=%d", conv.alice.ID), nil, bearer(conv.aliceToken))

	expectStatus(t, rec, http.StatusOK)
	body := decode(t, rec)
	if _, ok := body["unreadTotal"]; ok {
		t.Fatalf("sent must not have unreadTotal: %s", rec.Body.String())
	}
	got := messagesOf(t, body)
	if len(got) != 1 || got[0]["recipientName"] != "bob" {
		t.Fatalf("a user without a first or last name is named by username: %s", rec.Body.String())
	}
}

func TestMessageListPageSizeDefaultsTo10AndCapsAt100(t *testing.T) {
	s := newTestServer(t)
	conv := newConversation(s)
	for i := range 105 {
		conv.seed(conv.alice, conv.bob, i)
	}

	cases := map[string]int{"": 10, "&limit=500": 100, "&limit=0": 10, "&limit=100&page=2": 5, "&page=-1": 10}
	for query, want := range cases {
		t.Run(query, func(t *testing.T) {
			path := fmt.Sprintf("/v1/messages/inbox?recipientId=%d%s", conv.bob.ID, query)
			rec := s.request(http.MethodGet, path, nil, bearer(conv.bobToken))
			expectStatus(t, rec, http.StatusOK)
			body := decode(t, rec)
			if got := len(messagesOf(t, body)); got != want {
				t.Fatalf("got %d messages, want %d", got, want)
			}
			if body["limit"].(float64) > 100 || body["page"].(float64) < 1 {
				t.Fatalf("limit or page not clamped: %s", rec.Body.String())
			}
		})
	}
}

func TestDeletedUsersShowAsNullWithNoNameOrKey(t *testing.T) {
	s := newTestServer(t)
	conv := newConversation(s)
	msg := conv.seed(conv.alice, conv.bob, 1)
	s.db.Model(&msg).Update("sender_id", nil)

	inbox := s.request(http.MethodGet, fmt.Sprintf("/v1/messages/inbox?recipientId=%d", conv.bob.ID), nil, bearer(conv.bobToken))
	expectStatus(t, inbox, http.StatusOK)
	listed := messagesOf(t, decode(t, inbox))[0]

	single := s.request(http.MethodGet, fmt.Sprintf("/v1/messages/%d", msg.ID), nil, bearer(conv.bobToken))
	expectStatus(t, single, http.StatusOK)

	for name, got := range map[string]map[string]any{"inbox": listed, "get": decode(t, single)} {
		if got["senderId"] != nil || got["clientMessageId"] != nil {
			t.Fatalf("%s: deleted sender must show as null with no key: %v", name, got)
		}
	}
	if _, present := listed["senderName"]; !present || listed["senderName"] != nil {
		t.Fatalf("senderName must be null: %v", listed)
	}
}

func TestGetMessageReturnsTheFlatMessage(t *testing.T) {
	s := newTestServer(t)
	conv := newConversation(s)
	msg := conv.seed(conv.alice, conv.bob, 1)

	rec := s.request(http.MethodGet, fmt.Sprintf("/v1/messages/%d", msg.ID), nil, bearer(conv.bobToken))

	expectStatus(t, rec, http.StatusOK)
	body := decode(t, rec)
	if body["id"] != float64(msg.ID) || body["senderId"] != float64(conv.alice.ID) || body["clientMessageId"] != *msg.ClientMessageID {
		t.Fatalf("unexpected body %s", rec.Body.String())
	}
}

func TestPostReturnsTheFlatMessageWith201(t *testing.T) {
	s := newTestServer(t)
	conv := newConversation(s)

	body := conv.post(conv.aliceToken, map[string]any{
		"senderId": conv.alice.ID, "recipientId": conv.bob.ID, "subject": "Hi", "body": "Hello", "clientMessageId": "k1",
	})

	if _, wrapped := body["message"]; wrapped {
		t.Fatalf("message must not be wrapped: %v", body)
	}
	if body["subject"] != "Hi" || body["senderId"] != float64(conv.alice.ID) || body["id"] == nil {
		t.Fatalf("missing message fields: %v", body)
	}
	if body["threadId"] != nil || body["replyTo"] != nil || body["idempotencyReplayed"] != false {
		t.Fatalf("unexpected metadata: %v", body)
	}
	for _, key := range []string{"threadId", "replyTo", "idempotencyReplayed"} {
		if _, present := body[key]; !present {
			t.Fatalf("%s missing from %v", key, body)
		}
	}
}

func TestPostReplayReturns200WithTheSameFlatMessage(t *testing.T) {
	s := newTestServer(t)
	conv := newConversation(s)
	payload := map[string]any{"senderId": conv.alice.ID, "recipientId": conv.bob.ID, "body": "Once", "clientMessageId": "same"}
	first := conv.post(conv.aliceToken, payload)

	rec := s.request(http.MethodPost, "/v1/messages/post", payload, bearer(conv.aliceToken))

	expectStatus(t, rec, http.StatusOK)
	second := decode(t, rec)
	if first["id"] == nil || second["id"] != first["id"] || second["body"] != "Once" ||
		second["idempotencyReplayed"] != true || second["threadId"] != nil {
		t.Fatalf("unexpected replay %s", rec.Body.String())
	}
}

func TestPostStoresOnlyAllowedFields(t *testing.T) {
	s := newTestServer(t)
	conv := newConversation(s)

	body := conv.post(conv.aliceToken, map[string]any{
		"senderId": conv.alice.ID, "recipientId": conv.bob.ID, "body": "Hi",
		"id": 999, "readAt": "2020-01-01T00:00:00Z", "deletedBySender": "2020-01-01T00:00:00Z",
		"sentAt": "2000-01-01T00:00:00Z", "readerAddress": "1.2.3.4",
	})

	var stored models.Message
	s.db.First(&stored, uint(body["id"].(float64)))
	if stored.ID == 999 || stored.ReadAt != nil || stored.DeletedBySender != nil || stored.ReaderAddress != nil ||
		stored.SentAt.Year() == 2000 {
		t.Fatalf("server-controlled fields were set from the request: %+v", stored)
	}
}

func TestPostAndReplyValidateTheMessage(t *testing.T) {
	s := newTestServer(t)
	conv := newConversation(s)
	parent := conv.seed(conv.bob, conv.alice, 1)

	cases := map[string]struct {
		change  map[string]any
		message string
		detail  string
	}{
		"missing recipient": {map[string]any{"recipientId": nil}, "Validation error", "recipientId: is required"},
		"unknown recipient": {map[string]any{"recipientId": 99999}, "Recipient not found", ""},
		"long subject":      {map[string]any{"subject": strings.Repeat("a", 256)}, "Validation error", "subject: must be at most 255 characters"},
		"long address":      {map[string]any{"senderAddress": strings.Repeat("a", 256)}, "Validation error", "senderAddress: must be at most 255 characters"},
		"long body":         {map[string]any{"body": strings.Repeat("a", 10001)}, "Validation error", "body: must be at most 10000 characters"},
	}
	for _, route := range []string{"post", "reply"} {
		for name, tc := range cases {
			t.Run(route+" "+name, func(t *testing.T) {
				body := map[string]any{"senderId": conv.alice.ID, "recipientId": conv.bob.ID, "body": "Hi"}
				if route == "reply" {
					body["replyToId"] = parent.ID
				}
				for key, value := range tc.change {
					body[key] = value
				}
				rec := s.request(http.MethodPost, "/v1/messages/"+route, body, bearer(conv.aliceToken))
				expectStatus(t, rec, http.StatusBadRequest)
				envelope := errorBody(t, decode(t, rec))
				if envelope["message"] != tc.message {
					t.Fatalf("unexpected body %s", rec.Body.String())
				}
				if tc.detail != "" {
					expectValidationDetail(t, decode(t, rec), tc.detail)
				}
			})
		}
	}

	var count int64
	s.db.Model(&models.Message{}).Count(&count)
	if count != 1 {
		t.Fatalf("an invalid request stored a message: %d messages", count)
	}
}

func TestPostAcceptsABodyOfExactly10000Characters(t *testing.T) {
	s := newTestServer(t)
	conv := newConversation(s)

	conv.post(conv.aliceToken, map[string]any{
		"senderId": conv.alice.ID, "recipientId": conv.bob.ID,
		"body": strings.Repeat("é", 10000), "subject": strings.Repeat("a", 255),
	})
}

func TestRepliesToRepliesJoinTheOriginalThread(t *testing.T) {
	s := newTestServer(t)
	conv := newConversation(s)
	origin := conv.post(conv.aliceToken, map[string]any{"senderId": conv.alice.ID, "recipientId": conv.bob.ID, "body": "1"})

	first := conv.reply(conv.bobToken, map[string]any{
		"replyToId": origin["id"], "senderId": conv.bob.ID, "recipientId": conv.alice.ID, "body": "2",
	})
	second := conv.reply(conv.aliceToken, map[string]any{
		"replyToId": first["id"], "senderId": conv.alice.ID, "recipientId": conv.bob.ID, "body": "3",
	})

	if _, wrapped := first["message"]; wrapped || first["body"] != "2" || first["idempotencyReplayed"] != false {
		t.Fatalf("reply is not the flat message: %v", first)
	}
	if first["threadId"] == nil || second["threadId"] != first["threadId"] {
		t.Fatalf("a reply to a reply started a new thread: %v then %v", first["threadId"], second["threadId"])
	}
	if first["replyTo"] != origin["id"] || second["replyTo"] != first["id"] {
		t.Fatalf("replyTo is wrong: %v, %v", first["replyTo"], second["replyTo"])
	}
	var threads int64
	s.db.Model(&models.Thread{}).Count(&threads)
	if threads != 1 {
		t.Fatalf("got %d threads, want 1", threads)
	}

	for _, id := range []any{origin["id"], first["id"], second["id"]} {
		rec := s.request(http.MethodGet, fmt.Sprintf("/v1/messages/%v/thread", id), nil, bearer(conv.bobToken))
		expectStatus(t, rec, http.StatusOK)
		body := decode(t, rec)
		thread := body["thread"].(map[string]any)
		if thread["id"] != first["threadId"] || thread["originMsg"] != origin["id"] || thread["dateCreated"] == nil {
			t.Fatalf("thread via %v: %s", id, rec.Body.String())
		}
		got := messagesOf(t, body)
		if len(got) != 3 || got[0]["id"] != origin["id"] || got[0]["replyTo"] != nil ||
			got[1]["replyTo"] != origin["id"] || got[2]["replyTo"] != first["id"] {
			t.Fatalf("thread messages via %v: %s", id, rec.Body.String())
		}
		if _, present := got[0]["replyTo"]; !present {
			t.Fatalf("the origin must have replyTo: null")
		}
	}
}

func TestThreadOfAMessageWithNoRepliesIsNull(t *testing.T) {
	s := newTestServer(t)
	conv := newConversation(s)
	msg := conv.seed(conv.alice, conv.bob, 1)

	rec := s.request(http.MethodGet, fmt.Sprintf("/v1/messages/%d/thread", msg.ID), nil, bearer(conv.aliceToken))

	expectStatus(t, rec, http.StatusOK)
	body := decode(t, rec)
	if _, present := body["thread"]; !present || body["thread"] != nil {
		t.Fatalf("thread must be null: %s", rec.Body.String())
	}
	got := messagesOf(t, body)
	if len(got) != 1 || got[0]["id"] != float64(msg.ID) || got[0]["replyTo"] != nil {
		t.Fatalf("unexpected messages %s", rec.Body.String())
	}
}

func TestAFailedReplyLeavesNoPartialRecords(t *testing.T) {
	s := newTestServer(t)
	conv := newConversation(s)
	origin := conv.seed(conv.alice, conv.bob, 1)
	// Fail the thread_messages insert, the last write, so the new thread and message must roll back
	err := s.db.Callback().Create().Before("gorm:create").Register("fail_thread_links", func(db *gorm.DB) {
		if db.Statement.Table == "thread_messages" {
			db.AddError(errors.New("link insert failed"))
		}
	})
	if err != nil {
		t.Fatalf("register callback failed: %v", err)
	}

	rec := s.request(http.MethodPost, "/v1/messages/reply", map[string]any{
		"replyToId": origin.ID, "senderId": conv.bob.ID, "recipientId": conv.alice.ID, "body": "lost",
	}, bearer(conv.bobToken))

	expectStatus(t, rec, http.StatusInternalServerError)
	var messages, threadsAfter int64
	s.db.Model(&models.Message{}).Count(&messages)
	s.db.Model(&models.Thread{}).Count(&threadsAfter)
	if messages != 1 || threadsAfter != 0 {
		t.Fatalf("partial records left: %d messages, %d threads", messages, threadsAfter)
	}
}

func TestOnlyTheFirstReadIsRecorded(t *testing.T) {
	s := newTestServer(t)
	conv := newConversation(s)
	msg := conv.seed(conv.alice, conv.bob, 1)

	first := s.request(http.MethodPost, "/v1/messages/read", map[string]any{"id": msg.ID, "readerAddress": "10.0.0.1"}, bearer(conv.bobToken))
	expectStatus(t, first, http.StatusOK)
	if first.Body.String() != `{"status":"Message read successfully"}` {
		t.Fatalf("unexpected body %s", first.Body.String())
	}
	var afterFirst models.Message
	s.db.First(&afterFirst, msg.ID)

	second := s.request(http.MethodPost, "/v1/messages/read", map[string]any{"id": msg.ID, "readerAddress": "10.0.0.2"}, bearer(conv.bobToken))
	expectStatus(t, second, http.StatusOK)
	var afterSecond models.Message
	s.db.First(&afterSecond, msg.ID)

	if afterFirst.ReadAt == nil || *afterSecond.ReaderAddress != "10.0.0.1" || !afterSecond.ReadAt.Equal(*afterFirst.ReadAt) {
		t.Fatalf("a later read overwrote the first: %+v", afterSecond)
	}
}

func TestDeleteReturnsAStatusForTheCallersSide(t *testing.T) {
	s := newTestServer(t)
	conv := newConversation(s)
	msg := conv.seed(conv.alice, conv.bob, 1)

	cases := []struct {
		token  string
		by     uint
		status string
	}{
		{conv.aliceToken, conv.alice.ID, "Message deleted successfully by sender"},
		{conv.bobToken, conv.bob.ID, "Message deleted successfully by recipient"},
	}
	for _, tc := range cases {
		rec := s.request(http.MethodPost, "/v1/messages/delete", map[string]any{"id": msg.ID, "deletedBy": tc.by}, bearer(tc.token))
		expectStatus(t, rec, http.StatusOK)
		if rec.Body.String() != fmt.Sprintf(`{"status":%q}`, tc.status) {
			t.Fatalf("unexpected body %s", rec.Body.String())
		}
	}
}

func TestReplyReplayReturnsTheThreadAndReplyTo(t *testing.T) {
	s := newTestServer(t)
	conv := newConversation(s)
	origin := conv.seed(conv.alice, conv.bob, 1)
	payload := map[string]any{
		"replyToId": origin.ID, "senderId": conv.bob.ID, "recipientId": conv.alice.ID, "body": "Once", "clientMessageId": "r1",
	}
	first := conv.reply(conv.bobToken, payload)

	rec := s.request(http.MethodPost, "/v1/messages/reply", payload, bearer(conv.bobToken))

	expectStatus(t, rec, http.StatusOK)
	second := decode(t, rec)
	if second["id"] != first["id"] || second["threadId"] == nil || second["threadId"] != first["threadId"] ||
		second["replyTo"] != float64(origin.ID) || second["idempotencyReplayed"] != true {
		t.Fatalf("unexpected replay %s", rec.Body.String())
	}
}

// A reply can go to anyone, so a thread can hold messages between different people.
// Each caller sees only the thread messages they sent or received and haven't deleted.
func TestThreadShowsOnlyTheCallersOwnMessages(t *testing.T) {
	s := newTestServer(t)
	conv := newConversation(s)
	carol := s.createUser("carol", "password123")
	carolToken := s.login("carol", "password123")
	origin := conv.post(conv.aliceToken, map[string]any{"senderId": conv.alice.ID, "recipientId": conv.bob.ID, "body": "private"})
	toAlice := conv.reply(conv.bobToken, map[string]any{
		"replyToId": origin["id"], "senderId": conv.bob.ID, "recipientId": conv.alice.ID, "body": "also private",
	})
	toCarol := conv.reply(conv.bobToken, map[string]any{
		"replyToId": toAlice["id"], "senderId": conv.bob.ID, "recipientId": carol.ID, "body": "for carol",
	})

	idsSeenBy := func(token string, via any) []any {
		t.Helper()
		rec := s.request(http.MethodGet, fmt.Sprintf("/v1/messages/%v/thread", via), nil, bearer(token))
		expectStatus(t, rec, http.StatusOK)
		var ids []any
		for _, msg := range messagesOf(t, decode(t, rec)) {
			ids = append(ids, msg["id"])
		}
		return ids
	}

	if got := idsSeenBy(carolToken, toCarol["id"]); len(got) != 1 || got[0] != toCarol["id"] {
		t.Fatalf("carol sees %v, want only %v", got, toCarol["id"])
	}
	if got := idsSeenBy(conv.aliceToken, origin["id"]); len(got) != 2 || got[0] != origin["id"] || got[1] != toAlice["id"] {
		t.Fatalf("alice sees %v", got)
	}
	if got := idsSeenBy(conv.bobToken, origin["id"]); len(got) != 3 {
		t.Fatalf("bob sees %v, want all 3", got)
	}

	rec := s.request(http.MethodPost, "/v1/messages/delete", map[string]any{"id": toAlice["id"], "deletedBy": conv.alice.ID}, bearer(conv.aliceToken))
	expectStatus(t, rec, http.StatusOK)
	if got := idsSeenBy(conv.aliceToken, origin["id"]); len(got) != 1 || got[0] != origin["id"] {
		t.Fatalf("alice still sees the reply she deleted: %v", got)
	}
	if got := idsSeenBy(conv.bobToken, origin["id"]); len(got) != 3 {
		t.Fatalf("alice's delete hid messages from bob: %v", got)
	}
}
