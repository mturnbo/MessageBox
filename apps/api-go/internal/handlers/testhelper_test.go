package handlers_test

import (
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
