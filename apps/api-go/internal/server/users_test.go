package server_test

import (
	"encoding/json"
	"fmt"
	"net/http"
	"strings"
	"testing"

	"messagebox-api-go/internal/models"
)

var summaryKeys = []string{"firstName", "id", "lastName", "username"}

func keysOf(object map[string]any) []string {
	keys := make([]string, 0, len(object))
	for key := range object {
		keys = append(keys, key)
	}
	return keys
}

func expectKeys(t *testing.T, object map[string]any, want []string) {
	t.Helper()
	if len(object) != len(want) {
		t.Fatalf("keys = %v, want %v", keysOf(object), want)
	}
	for _, key := range want {
		if _, ok := object[key]; !ok {
			t.Fatalf("keys = %v, want %v", keysOf(object), want)
		}
	}
}

func decodeList(t *testing.T, body []byte) []map[string]any {
	t.Helper()
	var list []map[string]any
	if err := json.Unmarshal(body, &list); err != nil {
		t.Fatalf("decode %q failed: %v", body, err)
	}
	return list
}

func validRegistration(username string) map[string]any {
	return map[string]any{
		"username": username, "email": username + "@example.com", "password": "password123",
		"firstName": "New", "lastName": "User",
	}
}

func expectValidationDetail(t *testing.T, body map[string]any, want string) {
	t.Helper()
	envelope := errorBody(t, body)
	details, _ := envelope["details"].([]any)
	for _, detail := range details {
		if detail == want {
			return
		}
	}
	t.Fatalf("details %v missing %q", details, want)
}

func TestOtherUsersGetTheSummaryViewAndYouGetYourFullRecord(t *testing.T) {
	s := newTestServer(t)
	alice := s.createUser("alice", "password123")
	bob := s.createUser("bob", "password123")
	token := s.login("alice", "password123")

	for _, path := range []string{"/v1/users", "/v1/users/10/1"} {
		rec := s.request(http.MethodGet, path, nil, bearer(token))
		expectStatus(t, rec, http.StatusOK)
		for _, user := range decodeList(t, rec.Body.Bytes()) {
			if user["id"] == float64(alice.ID) {
				if user["email"] != "alice@example.com" {
					t.Fatalf("%s: own record is not the full view: %v", path, user)
				}
				continue
			}
			expectKeys(t, user, summaryKeys)
		}
	}

	other := s.request(http.MethodGet, fmt.Sprintf("/v1/users/%d", bob.ID), nil, bearer(token))
	expectStatus(t, other, http.StatusOK)
	expectKeys(t, decode(t, other), summaryKeys)

	for _, lookup := range []string{fmt.Sprint(alice.ID), "alice", "alice@example.com"} {
		own := s.request(http.MethodGet, "/v1/users/"+lookup, nil, bearer(token))
		expectStatus(t, own, http.StatusOK)
		if decode(t, own)["email"] != "alice@example.com" {
			t.Fatalf("lookup by %q did not return the full own record: %s", lookup, own.Body.String())
		}
	}
}

func TestUserListPageSizeDefaultsTo10AndCapsAt100(t *testing.T) {
	s := newTestServer(t)
	for i := range 105 {
		s.createUser(fmt.Sprintf("user%03d", i), "password123")
	}
	token := s.login("user000", "password123")

	cases := map[string]int{
		"/v1/users":                   10,
		"/v1/users?limit=500":         100,
		"/v1/users?limit=0":           10,
		"/v1/users?limit=abc":         10,
		"/v1/users?limit=100&page=2":  5,
		"/v1/users/500/1":             100,
		"/v1/users/20/6":              5,
		"/v1/users/20/0":              20,
		"/v1/users?limit=20&page=-3":  20,
		"/v1/users?limit=20&page=999": 0,
	}
	for path, want := range cases {
		t.Run(path, func(t *testing.T) {
			rec := s.request(http.MethodGet, path, nil, bearer(token))
			expectStatus(t, rec, http.StatusOK)
			if got := len(decodeList(t, rec.Body.Bytes())); got != want {
				t.Fatalf("got %d users, want %d", got, want)
			}
		})
	}
}

func TestRegisterValidatesEveryField(t *testing.T) {
	s := newTestServer(t)
	s.createUser("alice", "password123")
	token := s.login("alice", "password123")
	long := strings.Repeat("a", 256)

	cases := map[string]struct {
		field  string
		value  any
		detail string
	}{
		"invalid email":          {"email", "not-an-email", "email: must be a valid email address"},
		"short password":         {"password", "short", "password: must be at least 8 characters"},
		"password over 72 bytes": {"password", strings.Repeat("é", 37), "password: must be at most 72 bytes"},
		"numeric username":       {"username", "12345", "username: must not be numeric or contain @"},
		"username with @":        {"username", "new@user", "username: must not be numeric or contain @"},
		"long username":          {"username", long, "username: must be at most 255 characters"},
		"long first name":        {"firstName", long, "firstName: must be at most 255 characters"},
		"long last name":         {"lastName", long, "lastName: must be at most 255 characters"},
		"long device address":    {"deviceAddress", long, "deviceAddress: must be at most 255 characters"},
		"missing first name":     {"firstName", nil, "firstName: is required"},
	}
	for name, tc := range cases {
		t.Run(name, func(t *testing.T) {
			body := validRegistration("newuser")
			if tc.value == nil {
				delete(body, tc.field)
			} else {
				body[tc.field] = tc.value
			}
			rec := s.request(http.MethodPost, "/v1/users/register", body, bearer(token))
			expectStatus(t, rec, http.StatusBadRequest)
			expectValidationDetail(t, decode(t, rec), tc.detail)
		})
	}

	var count int64
	s.db.Model(&models.User{}).Count(&count)
	if count != 1 {
		t.Fatalf("an invalid registration created a user: %d users", count)
	}
}

func TestRegisterAcceptsBoundaryValues(t *testing.T) {
	s := newTestServer(t)
	s.createUser("alice", "password123")
	token := s.login("alice", "password123")

	body := validRegistration(strings.Repeat("b", 255))
	body["email"] = "boundary@example.com"
	body["password"] = strings.Repeat("é", 36)
	body["firstName"] = strings.Repeat("é", 255)
	rec := s.request(http.MethodPost, "/v1/users/register", body, bearer(token))
	expectStatus(t, rec, http.StatusCreated)

	minimal := validRegistration("user2b")
	minimal["password"] = "12345678"
	rec = s.request(http.MethodPost, "/v1/users/register", minimal, bearer(token))
	expectStatus(t, rec, http.StatusCreated)
	created := decode(t, rec)
	if created["username"] != "user2b" || created["id"] == nil {
		t.Fatalf("unexpected body %s", rec.Body.String())
	}
	if _, leaked := created["passwordHash"]; leaked {
		t.Fatal("the password hash must not be returned")
	}
}

func TestRegisterRejectsADuplicateEmailWith409(t *testing.T) {
	s := newTestServer(t)
	s.createUser("alice", "password123")
	token := s.login("alice", "password123")

	body := validRegistration("newuser")
	body["email"] = "alice@example.com"
	rec := s.request(http.MethodPost, "/v1/users/register", body, bearer(token))

	expectStatus(t, rec, http.StatusConflict)
}

func TestUpdateRejectsAUserUpdateThatIsNotAnObject(t *testing.T) {
	s := newTestServer(t)
	alice := s.createUser("alice", "password123")
	token := s.login("alice", "password123")

	cases := map[string]any{
		"string":  "firstName",
		"array":   []string{"firstName"},
		"number":  5,
		"null":    nil,
		"missing": "omit",
	}
	for name, value := range cases {
		t.Run(name, func(t *testing.T) {
			body := map[string]any{"id": alice.ID, "userUpdate": value}
			if value == "omit" {
				delete(body, "userUpdate")
			}
			rec := s.request(http.MethodPost, "/v1/users/update", body, bearer(token))
			expectStatus(t, rec, http.StatusBadRequest)
			envelope := errorBody(t, decode(t, rec))
			details, _ := envelope["details"].([]any)
			if len(details) != 1 || !strings.HasPrefix(details[0].(string), "userUpdate: ") {
				t.Fatalf("unexpected details %v", details)
			}
		})
	}
}

func TestUpdateValidatesFieldsLikeRegister(t *testing.T) {
	s := newTestServer(t)
	alice := s.createUser("alice", "password123")
	token := s.login("alice", "password123")

	cases := map[string]struct {
		field  string
		value  any
		detail string
	}{
		"invalid email":    {"email", "nope", "userUpdate.email: must be a valid email address"},
		"short password":   {"password", "short", "userUpdate.password: must be at least 8 characters"},
		"long password":    {"password", strings.Repeat("a", 73), "userUpdate.password: must be at most 72 bytes"},
		"numeric username": {"username", "42", "userUpdate.username: must not be numeric or contain @"},
		"long last name":   {"lastName", strings.Repeat("a", 256), "userUpdate.lastName: must be at most 255 characters"},
	}
	for name, tc := range cases {
		t.Run(name, func(t *testing.T) {
			body := map[string]any{"id": alice.ID, "userUpdate": map[string]any{tc.field: tc.value}}
			rec := s.request(http.MethodPost, "/v1/users/update", body, bearer(token))
			expectStatus(t, rec, http.StatusBadRequest)
			expectValidationDetail(t, decode(t, rec), tc.detail)
		})
	}
}

func TestUpdateReturnsTheUpdatedRecordAndIgnoresUnlistedFields(t *testing.T) {
	s := newTestServer(t)
	alice := s.createUser("alice", "password123")
	token := s.login("alice", "password123")

	rec := s.request(http.MethodPost, "/v1/users/update", map[string]any{
		"id": alice.ID,
		"userUpdate": map[string]any{
			"firstName": "Alicia", "email": "alicia@example.com", "id": 999, "passwordHash": "x", "dateCreated": "2000-01-01T00:00:00Z",
		},
	}, bearer(token))

	expectStatus(t, rec, http.StatusOK)
	body := decode(t, rec)
	if body["firstName"] != "Alicia" || body["email"] != "alicia@example.com" || body["id"] != float64(alice.ID) {
		t.Fatalf("response is not the updated record: %s", rec.Body.String())
	}
	var stored models.User
	s.db.First(&stored, alice.ID)
	if stored.PasswordHash != alice.PasswordHash || stored.FirstName != "Alicia" {
		t.Fatalf("stored record is wrong: %+v", stored)
	}
}

func TestUpdateRejectsATakenUsernameWith409(t *testing.T) {
	s := newTestServer(t)
	alice := s.createUser("alice", "password123")
	s.createUser("bob", "password123")
	token := s.login("alice", "password123")

	rec := s.request(http.MethodPost, "/v1/users/update", map[string]any{
		"id": alice.ID, "userUpdate": map[string]any{"username": "bob"},
	}, bearer(token))

	expectStatus(t, rec, http.StatusConflict)
}

func TestUpdatePasswordRehashesAndRevokesOldTokens(t *testing.T) {
	s := newTestServer(t)
	alice := s.createUser("alice", "password123")
	token := s.login("alice", "password123")

	rec := s.request(http.MethodPost, "/v1/users/update", map[string]any{
		"id": alice.ID, "userUpdate": map[string]any{"password": "new-password"},
	}, bearer(token))
	expectStatus(t, rec, http.StatusOK)

	expectStatus(t, s.request(http.MethodGet, "/v1/users", nil, bearer(token)), http.StatusUnauthorized)
	expectStatus(t, s.loginResponse("alice", "password123"), http.StatusUnauthorized)
	fresh := s.login("alice", "new-password")
	expectStatus(t, s.request(http.MethodGet, "/v1/users", nil, bearer(fresh)), http.StatusOK)
}

func TestDeleteUserKeepsTheirMessagesForTheOtherParty(t *testing.T) {
	s := newTestServer(t)
	alice := s.createUser("alice", "password123")
	bob := s.createUser("bob", "password123")
	aliceToken := s.login("alice", "password123")
	bobToken := s.login("bob", "password123")
	sent := models.Message{SenderID: new(alice.ID), RecipientID: new(bob.ID)}
	received := models.Message{SenderID: new(bob.ID), RecipientID: new(alice.ID)}
	s.db.Create(&sent)
	s.db.Create(&received)

	rec := s.request(http.MethodDelete, fmt.Sprintf("/v1/users/delete/%d", alice.ID), nil, bearer(aliceToken))
	expectStatus(t, rec, http.StatusOK)
	if decode(t, rec)["username"] != "alice" {
		t.Fatalf("delete did not return the deleted user: %s", rec.Body.String())
	}

	var users int64
	s.db.Model(&models.User{}).Where("id = ?", alice.ID).Count(&users)
	if users != 0 {
		t.Fatal("the user was not deleted")
	}

	var stored []models.Message
	s.db.Order("id").Find(&stored)
	if len(stored) != 2 || stored[0].SenderID != nil || *stored[0].RecipientID != bob.ID ||
		*stored[1].SenderID != bob.ID || stored[1].RecipientID != nil {
		t.Fatalf("messages after delete: %+v", stored)
	}

	inbox := s.request(http.MethodGet, fmt.Sprintf("/v1/messages/inbox?recipientId=%d", bob.ID), nil, bearer(bobToken))
	expectStatus(t, inbox, http.StatusOK)
	got := decode(t, inbox)["messages"].([]any)
	if len(got) != 1 || got[0].(map[string]any)["senderId"] != nil {
		t.Fatalf("bob's inbox after alice was deleted: %s", inbox.Body.String())
	}
	msg := s.request(http.MethodGet, fmt.Sprintf("/v1/messages/%d", sent.ID), nil, bearer(bobToken))
	expectStatus(t, msg, http.StatusOK)
}

func TestUpdateWithNoAllowedFieldsReturnsTheUnchangedRecord(t *testing.T) {
	s := newTestServer(t)
	alice := s.createUser("alice", "password123")
	token := s.login("alice", "password123")

	for name, update := range map[string]map[string]any{"empty": {}, "only unlisted": {"id": 999}} {
		t.Run(name, func(t *testing.T) {
			rec := s.request(http.MethodPost, "/v1/users/update", map[string]any{"id": alice.ID, "userUpdate": update}, bearer(token))
			expectStatus(t, rec, http.StatusOK)
			if decode(t, rec)["username"] != "alice" {
				t.Fatalf("unexpected body %s", rec.Body.String())
			}
		})
	}
}
