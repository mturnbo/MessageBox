package middleware_test

import (
	"net/http"
	"net/http/httptest"
	"testing"

	"messagebox-api-go/internal/database"
	"messagebox-api-go/internal/middleware"
	"messagebox-api-go/internal/models"

	"github.com/gin-gonic/gin"
	"gorm.io/driver/sqlite"
	"gorm.io/gorm"
)

// setupAuth configures tokens and an in-memory database holding alice, and returns a router whose
// /protected route echoes the user RequireAuth stored in the context
func setupAuth(t *testing.T) (*gin.Engine, models.User) {
	t.Helper()
	middleware.ConfigureTokens(middleware.TokenSettings{
		Secret: "test-secret", Issuer: "messagebox-api-go", Audience: "messagebox", AccessExpiration: "1h",
	})
	db, err := gorm.Open(sqlite.Open(":memory:"), &gorm.Config{})
	if err != nil {
		t.Fatalf("open db: %v", err)
	}
	if err := db.AutoMigrate(&models.User{}); err != nil {
		t.Fatalf("migrate: %v", err)
	}
	database.DB = db
	user := models.User{Username: "alice", Email: "alice@example.com", PasswordHash: "hash", FirstName: "A", LastName: "B"}
	db.Create(&user)

	gin.SetMode(gin.TestMode)
	r := gin.New()
	r.GET("/protected", middleware.RequireAuth(), func(c *gin.Context) {
		c.JSON(http.StatusOK, gin.H{"id": c.GetUint(middleware.UserIDKey), "username": c.GetString(middleware.UsernameKey)})
	})
	return r, user
}

func get(r *gin.Engine, authorization string) *httptest.ResponseRecorder {
	w := httptest.NewRecorder()
	req, _ := http.NewRequest(http.MethodGet, "/protected", nil)
	if authorization != "" {
		req.Header.Set("Authorization", authorization)
	}
	r.ServeHTTP(w, req)
	return w
}

func expect401(t *testing.T, w *httptest.ResponseRecorder, message string) {
	t.Helper()
	if w.Code != http.StatusUnauthorized {
		t.Fatalf("status = %d, want 401", w.Code)
	}
	want := `{"error":{"message":"` + message + `"}}`
	if w.Body.String() != want {
		t.Fatalf("body = %s, want %s", w.Body.String(), want)
	}
}

func TestRequireAuth_ValidToken_SetsTheUser(t *testing.T) {
	r, user := setupAuth(t)
	token, _ := middleware.CreateAccessToken(user)

	w := get(r, "Bearer "+token)

	if w.Code != http.StatusOK {
		t.Fatalf("status = %d, want 200; body %s", w.Code, w.Body.String())
	}
	if w.Body.String() != `{"id":1,"username":"alice"}` {
		t.Fatalf("body = %s", w.Body.String())
	}
}

func TestRequireAuth_NoHeader_Returns401(t *testing.T) {
	r, _ := setupAuth(t)
	expect401(t, get(r, ""), "Access token required")
}

func TestRequireAuth_NotBearer_Returns401(t *testing.T) {
	r, _ := setupAuth(t)
	expect401(t, get(r, "Basic abc"), "Access token required")
}

func TestRequireAuth_InvalidToken_Returns401(t *testing.T) {
	r, _ := setupAuth(t)
	expect401(t, get(r, "Bearer not.a.real.token"), "Invalid or expired token")
}

func TestRequireAuth_RefreshToken_Returns401(t *testing.T) {
	r, user := setupAuth(t)
	token, _ := middleware.CreateRefreshToken(user)
	expect401(t, get(r, "Bearer "+token), "Invalid or expired token")
}

func TestRequireAuth_DeletedUser_Returns401(t *testing.T) {
	r, user := setupAuth(t)
	token, _ := middleware.CreateAccessToken(user)
	database.DB.Delete(&user)

	expect401(t, get(r, "Bearer "+token), "Authenticated user not found")
}

func TestRequireAuth_PasswordChanged_Returns401(t *testing.T) {
	r, user := setupAuth(t)
	token, _ := middleware.CreateAccessToken(user)
	database.DB.Model(&user).Update("password_hash", "new-hash")

	expect401(t, get(r, "Bearer "+token), "Authenticated user not found")
}
