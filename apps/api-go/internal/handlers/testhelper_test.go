package handlers_test

import (
	"fmt"
	"testing"

	"messagebox-api-go/internal/database"
	"messagebox-api-go/internal/handlers"
	"messagebox-api-go/internal/middleware"
	"messagebox-api-go/internal/models"

	"github.com/gin-gonic/gin"
	"gorm.io/driver/sqlite"
	"gorm.io/gorm"
)

func newTestDB(t *testing.T) *gorm.DB {
	t.Helper()
	db, err := gorm.Open(sqlite.Open(":memory:"), &gorm.Config{TranslateError: true})
	if err != nil {
		t.Fatalf("failed to open test db: %v", err)
	}
	if err := db.AutoMigrate(
		&models.User{},
		&models.Message{},
		&models.Thread{},
		&models.ThreadMessage{},
	); err != nil {
		t.Fatalf("automigrate failed: %v", err)
	}
	database.DB = db
	middleware.ConfigureTokens(middleware.TokenSettings{
		Secret: "test-secret", Issuer: "messagebox-api-go", Audience: "messagebox",
		AccessExpiration: "1h", RefreshExpiration: "168h",
	})
	return db
}

func newTestRouter() *gin.Engine {
	gin.SetMode(gin.TestMode)
	handlers.RegisterValidators()
	return gin.New()
}

// newTestRouterAs sets the caller like RequireAuth does, for handlers that check who is asking
func newTestRouterAs(userID uint) *gin.Engine {
	r := newTestRouter()
	r.Use(func(c *gin.Context) {
		c.Set(middleware.UserIDKey, userID)
		c.Next()
	})
	return r
}

// seedUsersWithIDs stores users with fixed ids, for handlers that check the sender or recipient exists
func seedUsersWithIDs(t *testing.T, db *gorm.DB, ids ...uint) {
	t.Helper()
	for _, id := range ids {
		user := models.User{
			ID: id, Username: fmt.Sprintf("user%d", id), Email: fmt.Sprintf("user%d@example.com", id),
			PasswordHash: "unused", FirstName: "Test", LastName: "User",
		}
		if err := db.Create(&user).Error; err != nil {
			t.Fatalf("seed user %d failed: %v", id, err)
		}
	}
}
