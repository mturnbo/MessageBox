package server_test

import (
	"net/http"
	"testing"
)

func TestPasswordChangeRevokesExistingTokens(t *testing.T) {
	s := newTestServer(t)
	alice := s.createUser("alice", "password123")
	oldToken := s.login("alice", "password123")

	update := s.request(http.MethodPost, "/v1/users/update", map[string]any{
		"id": alice.ID, "userUpdate": map[string]string{"password": "new-password-456"},
	}, bearer(oldToken))
	expectStatus(t, update, http.StatusOK)

	expectStatus(t, s.request(http.MethodGet, "/v1/users/alice", nil, bearer(oldToken)), http.StatusUnauthorized)
	newToken := s.login("alice", "new-password-456")
	expectStatus(t, s.request(http.MethodGet, "/v1/users/alice", nil, bearer(newToken)), http.StatusOK)
}

func TestDeletedUsersTokenIsRejected(t *testing.T) {
	s := newTestServer(t)
	s.createUser("alice", "password123")
	token := s.login("alice", "password123")

	expectStatus(t, s.request(http.MethodDelete, "/v1/users/delete/1", nil, bearer(token)), http.StatusOK)

	expectStatus(t, s.request(http.MethodGet, "/v1/users", nil, bearer(token)), http.StatusUnauthorized)
}

func TestRefreshTokenIsNotAnAccessToken(t *testing.T) {
	s := newTestServer(t)
	s.createUser("alice", "password123")
	login := s.request(http.MethodPost, "/v1/auth", map[string]string{"username": "alice", "password": "password123"}, nil)
	refreshToken, _ := decode(t, login)["refreshToken"].(string)
	if refreshToken == "" {
		t.Fatalf("login returned no refresh token: %s", login.Body.String())
	}

	expectStatus(t, s.request(http.MethodGet, "/v1/users", nil, bearer(refreshToken)), http.StatusUnauthorized)
}
