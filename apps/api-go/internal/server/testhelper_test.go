package server_test

import (
	"bytes"
	"encoding/json"
	"net/http/httptest"
	"testing"

	"messagebox-api-go/internal/config"
	"messagebox-api-go/internal/database"
	"messagebox-api-go/internal/models"
	"messagebox-api-go/internal/server"

	"github.com/gin-gonic/gin"
	"golang.org/x/crypto/bcrypt"
	"gorm.io/driver/sqlite"
	"gorm.io/gorm"
)

const testSecret = "test-secret"

// testServer runs requests through the full router and middleware against an in-memory SQLite database
type testServer struct {
	t      *testing.T
	db     *gorm.DB
	router *gin.Engine
}

func newTestServer(t *testing.T) *testServer {
	t.Helper()
	t.Setenv("JWT_SECRET", testSecret)
	t.Setenv("JWT_EXPIRATION_TIME", "1h")
	gin.SetMode(gin.TestMode)

	db, err := gorm.Open(sqlite.Open(":memory:"), &gorm.Config{TranslateError: true})
	if err != nil {
		t.Fatalf("failed to open test db: %v", err)
	}
	if err := db.AutoMigrate(&models.User{}, &models.Message{}, &models.Thread{}, &models.ThreadMessage{}); err != nil {
		t.Fatalf("automigrate failed: %v", err)
	}
	database.DB = db

	cfg := &config.Config{
		JWTSecret: testSecret, JWTExpirationTime: "1h", JWTRefreshExpiration: "168h",
		JWTIssuer: "messagebox-api-go", JWTAudience: "messagebox",
	}
	return &testServer{t: t, db: db, router: server.New(cfg)}
}

func (s *testServer) createUser(username, password string) models.User {
	s.t.Helper()
	hash, err := bcrypt.GenerateFromPassword([]byte(password), bcrypt.MinCost)
	if err != nil {
		s.t.Fatalf("hash failed: %v", err)
	}
	user := models.User{
		Username:     username,
		Email:        username + "@example.com",
		PasswordHash: string(hash),
		FirstName:    "First",
		LastName:     "Last",
	}
	if err := s.db.Create(&user).Error; err != nil {
		s.t.Fatalf("create user failed: %v", err)
	}
	return user
}

// request sends body as JSON (when not nil) and returns the recorded response
func (s *testServer) request(method, path string, body any, headers map[string]string) *httptest.ResponseRecorder {
	s.t.Helper()
	var payload bytes.Buffer
	if body != nil {
		if err := json.NewEncoder(&payload).Encode(body); err != nil {
			s.t.Fatalf("encode body failed: %v", err)
		}
	}
	req := httptest.NewRequest(method, path, &payload)
	req.Header.Set("Content-Type", "application/json")
	for key, value := range headers {
		req.Header.Set(key, value)
	}
	rec := httptest.NewRecorder()
	s.router.ServeHTTP(rec, req)
	return rec
}

func decode(t *testing.T, rec *httptest.ResponseRecorder) map[string]any {
	t.Helper()
	var body map[string]any
	if err := json.Unmarshal(rec.Body.Bytes(), &body); err != nil {
		t.Fatalf("decode %q failed: %v", rec.Body.String(), err)
	}
	return body
}

func bearer(token string) map[string]string {
	return map[string]string{"Authorization": "Bearer " + token}
}

func expectStatus(t *testing.T, rec *httptest.ResponseRecorder, want int) {
	t.Helper()
	if rec.Code != want {
		t.Fatalf("status = %d, want %d; body %s", rec.Code, want, rec.Body.String())
	}
}
