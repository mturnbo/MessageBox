package server_test

import (
	"net/http"
	"testing"

	"messagebox-api-go/internal/apierror"

	"github.com/gin-gonic/gin"
)

// errorBody returns the envelope's error object, failing if the response isn't { "error": {...} }
func errorBody(t *testing.T, body map[string]any) map[string]any {
	t.Helper()
	envelope, ok := body["error"].(map[string]any)
	if !ok {
		t.Fatalf("response is not an error envelope: %v", body)
	}
	if _, ok := envelope["message"].(string); !ok {
		t.Fatalf("error envelope has no message: %v", envelope)
	}
	return envelope
}

func (s *testServer) login(username, password string) string {
	s.t.Helper()
	rec := s.request(http.MethodPost, "/v1/auth", map[string]string{"username": username, "password": password}, nil)
	expectStatus(s.t, rec, http.StatusOK)
	return decode(s.t, rec)["token"].(string)
}

func TestValidationErrorsReturn400WithFieldDetails(t *testing.T) {
	s := newTestServer(t)
	s.createUser("alice", "password123")
	token := s.login("alice", "password123")

	rec := s.request(http.MethodPost, "/v1/users/register", map[string]string{"username": "bob"}, bearer(token))

	expectStatus(t, rec, http.StatusBadRequest)
	envelope := errorBody(t, decode(t, rec))
	if envelope["message"] != "Validation error" {
		t.Fatalf("message = %v, want Validation error", envelope["message"])
	}
	details, _ := envelope["details"].([]any)
	want := map[string]bool{"email: is required": false, "password: is required": false}
	for _, detail := range details {
		if _, ok := want[detail.(string)]; ok {
			want[detail.(string)] = true
		}
	}
	for detail, found := range want {
		if !found {
			t.Errorf("details %v missing %q", details, detail)
		}
	}
}

func TestMalformedJSONReturns400(t *testing.T) {
	s := newTestServer(t)
	s.createUser("alice", "password123")
	token := s.login("alice", "password123")

	rec := s.request(http.MethodPost, "/v1/messages/post", "not an object", bearer(token))

	expectStatus(t, rec, http.StatusBadRequest)
	if errorBody(t, decode(t, rec))["message"] != "Validation error" {
		t.Fatalf("unexpected body %s", rec.Body.String())
	}
}

func TestMissingTokenReturns401Envelope(t *testing.T) {
	s := newTestServer(t)

	rec := s.request(http.MethodGet, "/v1/users", nil, nil)

	expectStatus(t, rec, http.StatusUnauthorized)
	errorBody(t, decode(t, rec))
}

func TestUnknownRouteReturns404Envelope(t *testing.T) {
	s := newTestServer(t)

	rec := s.request(http.MethodGet, "/v1/nope", nil, nil)

	expectStatus(t, rec, http.StatusNotFound)
	if errorBody(t, decode(t, rec))["message"] != "Not Found" {
		t.Fatalf("unexpected body %s", rec.Body.String())
	}
}

func TestMissingResourceReturns404Envelope(t *testing.T) {
	s := newTestServer(t)
	s.createUser("alice", "password123")
	token := s.login("alice", "password123")

	rec := s.request(http.MethodGet, "/v1/users/nobody", nil, bearer(token))

	expectStatus(t, rec, http.StatusNotFound)
	if errorBody(t, decode(t, rec))["message"] != "User not found" {
		t.Fatalf("unexpected body %s", rec.Body.String())
	}
}

func TestDuplicateUserReturns409(t *testing.T) {
	s := newTestServer(t)
	s.createUser("alice", "password123")
	token := s.login("alice", "password123")
	payload := map[string]string{
		"username": "alice", "email": "new@example.com", "password": "password123", "firstName": "A", "lastName": "B",
	}

	rec := s.request(http.MethodPost, "/v1/users/register", payload, bearer(token))

	expectStatus(t, rec, http.StatusConflict)
	if errorBody(t, decode(t, rec))["message"] != "Username or email already exists" {
		t.Fatalf("unexpected body %s", rec.Body.String())
	}
}

func TestDuplicateEmailOnUpdateReturns409(t *testing.T) {
	s := newTestServer(t)
	alice := s.createUser("alice", "password123")
	s.createUser("bob", "password123")
	token := s.login("alice", "password123")
	payload := map[string]any{"id": alice.ID, "userUpdate": map[string]string{"email": "bob@example.com"}}

	rec := s.request(http.MethodPost, "/v1/users/update", payload, bearer(token))

	expectStatus(t, rec, http.StatusConflict)
	errorBody(t, decode(t, rec))
}

func TestCreatesReturn201(t *testing.T) {
	s := newTestServer(t)
	alice := s.createUser("alice", "password123")
	bob := s.createUser("bob", "password123")
	token := s.login("alice", "password123")

	user := s.request(http.MethodPost, "/v1/users/register", map[string]string{
		"username": "carol", "email": "carol@example.com", "password": "password123", "firstName": "C", "lastName": "D",
	}, bearer(token))
	expectStatus(t, user, http.StatusCreated)

	post := s.request(http.MethodPost, "/v1/messages/post", map[string]any{
		"senderId": alice.ID, "recipientId": bob.ID, "body": "Hi",
	}, bearer(token))
	expectStatus(t, post, http.StatusCreated)
	messageID := decode(t, post)["message"].(map[string]any)["id"]

	reply := s.request(http.MethodPost, "/v1/messages/reply", map[string]any{
		"replyToId": messageID, "senderId": alice.ID, "recipientId": bob.ID, "body": "Again",
	}, bearer(token))
	expectStatus(t, reply, http.StatusCreated)
}

func TestDeleteUserReturns200WithTheDeletedUser(t *testing.T) {
	s := newTestServer(t)
	alice := s.createUser("alice", "password123")
	token := s.login("alice", "password123")

	rec := s.request(http.MethodDelete, "/v1/users/delete/1", nil, bearer(token))

	expectStatus(t, rec, http.StatusOK)
	if decode(t, rec)["id"] != float64(alice.ID) {
		t.Fatalf("unexpected body %s", rec.Body.String())
	}
}

func TestPanicReturnsGeneric500Envelope(t *testing.T) {
	s := newTestServer(t)
	s.router.GET("/v1/panic", func(c *gin.Context) { panic("SELECT * FROM secrets") })

	rec := s.request(http.MethodGet, "/v1/panic", nil, nil)

	expectStatus(t, rec, http.StatusInternalServerError)
	if errorBody(t, decode(t, rec))["message"] != "Internal Server Error" {
		t.Fatalf("unexpected body %s", rec.Body.String())
	}
}

func TestErrorEnvelopeIncludesRequestIDWhenSet(t *testing.T) {
	s := newTestServer(t)
	s.router.GET("/v1/with-request-id", func(c *gin.Context) {
		c.Set(apierror.RequestIDKey, "11111111-1111-4111-8111-111111111111")
		apierror.Send(c, http.StatusBadRequest, "bad")
	})

	rec := s.request(http.MethodGet, "/v1/with-request-id", nil, nil)

	if errorBody(t, decode(t, rec))["requestId"] != "11111111-1111-4111-8111-111111111111" {
		t.Fatalf("unexpected body %s", rec.Body.String())
	}
}
