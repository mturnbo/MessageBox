package server_test

import (
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"messagebox-api-go/internal/models"

	"golang.org/x/crypto/bcrypt"
)

func cookieNamed(rec *httptest.ResponseRecorder, name string) *http.Cookie {
	for _, cookie := range rec.Result().Cookies() {
		if cookie.Name == name {
			return cookie
		}
	}
	return nil
}

func withRefreshCookie(value string) map[string]string {
	return map[string]string{"Cookie": "mb_refresh_token=" + value}
}

func (s *testServer) loginResponse(username, password string) *httptest.ResponseRecorder {
	return s.request(http.MethodPost, "/v1/auth", map[string]string{"username": username, "password": password}, nil)
}

func TestLoginRejectsMissingOrNonStringFieldsWith400(t *testing.T) {
	s := newTestServer(t)
	s.createUser("alice", "password123")

	cases := map[string]any{
		"no body fields":      map[string]any{},
		"missing password":    map[string]any{"username": "alice"},
		"missing username":    map[string]any{"password": "password123"},
		"empty username":      map[string]any{"username": "", "password": "password123"},
		"numeric username":    map[string]any{"username": 123, "password": "password123"},
		"array password":      map[string]any{"username": "alice", "password": []string{"password123"}},
		"body is not object":  "alice",
		"null password value": map[string]any{"username": "alice", "password": nil},
	}
	for name, body := range cases {
		t.Run(name, func(t *testing.T) {
			rec := s.request(http.MethodPost, "/v1/auth", body, nil)
			expectStatus(t, rec, http.StatusBadRequest)
			if errorBody(t, decode(t, rec))["message"] != "username and password are required" {
				t.Fatalf("unexpected body %s", rec.Body.String())
			}
		})
	}
}

func TestLoginRejectsUnknownUserAndWrongPasswordAlike(t *testing.T) {
	s := newTestServer(t)
	s.createUser("alice", "password123")

	for name, rec := range map[string]*httptest.ResponseRecorder{
		"unknown user":   s.loginResponse("nobody", "password123"),
		"wrong password": s.loginResponse("alice", "wrong-password"),
	} {
		t.Run(name, func(t *testing.T) {
			expectStatus(t, rec, http.StatusUnauthorized)
			if rec.Body.String() != `{"error":{"message":"Invalid credentials"}}` {
				t.Fatalf("body = %s", rec.Body.String())
			}
			if cookieNamed(rec, "mb_refresh_token") != nil {
				t.Fatal("a failed login must not set the refresh cookie")
			}
		})
	}
}

func TestLoginAcceptsAnEmailAsTheUsername(t *testing.T) {
	s := newTestServer(t)
	s.createUser("alice", "password123")

	rec := s.loginResponse("alice@example.com", "password123")

	expectStatus(t, rec, http.StatusOK)
	if decode(t, rec)["username"] != "alice" {
		t.Fatalf("body = %s", rec.Body.String())
	}
}

func TestLoginAcceptsA2bHashWrittenByNodeOrPython(t *testing.T) {
	s := newTestServer(t)
	hash, _ := bcrypt.GenerateFromPassword([]byte("password123"), bcrypt.MinCost)
	user := models.User{
		Username: "nodeuser", Email: "nodeuser@example.com", FirstName: "N", LastName: "U",
		PasswordHash: "$2b$" + string(hash[4:]),
	}
	s.db.Create(&user)

	expectStatus(t, s.loginResponse("nodeuser", "password123"), http.StatusOK)
}

func TestLoginReturnsTheTokenAndSetsOnlyTheRefreshCookie(t *testing.T) {
	s := newTestServer(t)
	s.createUser("alice", "password123")

	rec := s.loginResponse("alice", "password123")

	expectStatus(t, rec, http.StatusOK)
	body := decode(t, rec)
	if body["username"] != "alice" || body["token"] == "" {
		t.Fatalf("body = %s", rec.Body.String())
	}
	if _, ok := body["refreshToken"]; ok {
		t.Fatal("the refresh token must only be in the cookie")
	}
	cookie := cookieNamed(rec, "mb_refresh_token")
	if cookie == nil || cookie.Value == "" {
		t.Fatal("expected the mb_refresh_token cookie")
	}
	if !cookie.HttpOnly || !cookie.Secure || cookie.SameSite != http.SameSiteStrictMode {
		t.Errorf("cookie flags: HttpOnly=%v Secure=%v SameSite=%v", cookie.HttpOnly, cookie.Secure, cookie.SameSite)
	}
	if cookie.Path != "/v1/auth/refresh" {
		t.Errorf("path = %q, want /v1/auth/refresh", cookie.Path)
	}
	if cookie.MaxAge != int((168 * time.Hour).Seconds()) {
		t.Errorf("max age = %d, want the refresh token lifetime", cookie.MaxAge)
	}
}

func TestLoginRecordsLastSeen(t *testing.T) {
	s := newTestServer(t)
	alice := s.createUser("alice", "password123")

	expectStatus(t, s.loginResponse("alice", "password123"), http.StatusOK)

	var stored models.User
	s.db.First(&stored, alice.ID)
	if stored.LastLogin == nil || time.Since(*stored.LastLogin) > time.Minute {
		t.Fatalf("last_seen = %v, want now", stored.LastLogin)
	}
}

func TestRefreshWithTheCookieIssuesAWorkingAccessToken(t *testing.T) {
	s := newTestServer(t)
	s.createUser("alice", "password123")
	cookie := cookieNamed(s.loginResponse("alice", "password123"), "mb_refresh_token")

	rec := s.request(http.MethodPost, "/v1/auth/refresh", nil, withRefreshCookie(cookie.Value))

	expectStatus(t, rec, http.StatusOK)
	token, _ := decode(t, rec)["token"].(string)
	expectStatus(t, s.request(http.MethodGet, "/v1/users", nil, bearer(token)), http.StatusOK)
}

func TestRefreshRejects(t *testing.T) {
	s := newTestServer(t)
	s.createUser("alice", "password123")
	cookie := cookieNamed(s.loginResponse("alice", "password123"), "mb_refresh_token")
	accessToken := s.login("alice", "password123")

	cases := map[string]map[string]string{
		"no cookie":                 nil,
		"access token in cookie":    withRefreshCookie(accessToken),
		"garbage cookie":            withRefreshCookie("not.a.jwt"),
		"refresh token as a bearer": bearer(cookie.Value),
	}
	for name, headers := range cases {
		t.Run(name, func(t *testing.T) {
			rec := s.request(http.MethodPost, "/v1/auth/refresh", nil, headers)
			expectStatus(t, rec, http.StatusUnauthorized)
			if rec.Body.String() != `{"error":{"message":"Invalid refresh token"}}` {
				t.Fatalf("body = %s", rec.Body.String())
			}
		})
	}
}

func TestRefreshRejectsTheCookieAfterAPasswordChange(t *testing.T) {
	s := newTestServer(t)
	alice := s.createUser("alice", "password123")
	cookie := cookieNamed(s.loginResponse("alice", "password123"), "mb_refresh_token")
	s.db.Model(&alice).Update("password_hash", "changed")

	expectStatus(t, s.request(http.MethodPost, "/v1/auth/refresh", nil, withRefreshCookie(cookie.Value)), http.StatusUnauthorized)
}

func TestRefreshRejectsTheCookieOfADeletedUser(t *testing.T) {
	s := newTestServer(t)
	alice := s.createUser("alice", "password123")
	cookie := cookieNamed(s.loginResponse("alice", "password123"), "mb_refresh_token")
	s.db.Delete(&alice)

	expectStatus(t, s.request(http.MethodPost, "/v1/auth/refresh", nil, withRefreshCookie(cookie.Value)), http.StatusUnauthorized)
}

func TestLogoutClearsTheRefreshCookie(t *testing.T) {
	s := newTestServer(t)

	rec := s.request(http.MethodPost, "/v1/auth/logout", nil, nil)

	expectStatus(t, rec, http.StatusNoContent)
	cookie := cookieNamed(rec, "mb_refresh_token")
	if cookie == nil {
		t.Fatal("expected a Set-Cookie clearing mb_refresh_token")
	}
	if cookie.Value != "" || cookie.MaxAge >= 0 || cookie.Path != "/v1/auth/refresh" {
		t.Fatalf("cookie = %+v, want an expired cookie on the refresh path", cookie)
	}
}
