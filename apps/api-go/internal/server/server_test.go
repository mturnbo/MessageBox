package server_test

import (
	"net/http"
	"testing"
)

func TestHealthIsPublic(t *testing.T) {
	s := newTestServer(t)

	rec := s.request(http.MethodGet, "/v1/health", nil, nil)

	expectStatus(t, rec, http.StatusOK)
}

func TestProtectedRoutesRequireAToken(t *testing.T) {
	s := newTestServer(t)

	for _, path := range []string{"/v1/users", "/v1/messages/inbox?recipientId=1"} {
		rec := s.request(http.MethodGet, path, nil, nil)
		expectStatus(t, rec, http.StatusUnauthorized)
	}
}

func TestLoginTokenReachesProtectedRoutes(t *testing.T) {
	s := newTestServer(t)
	alice := s.createUser("alice", "password123")

	login := s.request(http.MethodPost, "/v1/auth", map[string]string{"username": "alice", "password": "password123"}, nil)
	expectStatus(t, login, http.StatusOK)
	token, _ := decode(t, login)["token"].(string)
	if token == "" {
		t.Fatalf("login returned no token: %s", login.Body.String())
	}

	rec := s.request(http.MethodGet, "/v1/users/alice", nil, bearer(token))

	expectStatus(t, rec, http.StatusOK)
	if got := decode(t, rec)["id"]; got != float64(alice.ID) {
		t.Fatalf("id = %v, want %d", got, alice.ID)
	}
}

func TestNamedMessageRoutesWinOverTheIDWildcard(t *testing.T) {
	s := newTestServer(t)
	s.createUser("alice", "password123")
	login := s.request(http.MethodPost, "/v1/auth", map[string]string{"username": "alice", "password": "password123"}, nil)
	token, _ := decode(t, login)["token"].(string)

	rec := s.request(http.MethodGet, "/v1/messages/inbox?recipientId=1", nil, bearer(token))

	expectStatus(t, rec, http.StatusOK)
}
