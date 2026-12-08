package server

import (
	"net/http"

	"messagebox-api-go/internal/config"
	"messagebox-api-go/internal/handlers"
	"messagebox-api-go/internal/middleware"

	"github.com/gin-gonic/gin"
)

// New builds the router with every route and middleware, so tests exercise the same wiring as main
func New(cfg *config.Config) *gin.Engine {
	r := gin.Default()

	if cfg.Origin != "" {
		r.Use(corsMiddleware("http://localhost:" + cfg.Origin))
	}

	v1 := r.Group("/v1")

	v1.GET("/health", handlers.Health)

	auth := v1.Group("/auth")
	auth.POST("", handlers.Login)
	auth.POST("/refresh", handlers.RefreshToken)

	users := v1.Group("/users", middleware.RequireAuth())
	users.GET("", handlers.GetUsers)
	users.GET("/:id/:page", handlers.GetUsers)
	users.GET("/:id", handlers.GetUser)
	users.POST("/register", handlers.CreateUser)
	users.POST("/update", handlers.UpdateUser)
	users.DELETE("/delete/:id", handlers.DeleteUser)

	// Named sub-paths must be registered before /:id wildcards
	msgs := v1.Group("/messages", middleware.RequireAuth())
	msgs.GET("/inbox", handlers.GetInbox)
	msgs.GET("/sent", handlers.GetSent)
	msgs.GET("/:id/thread", handlers.GetThread)
	msgs.GET("/:id", handlers.GetMessage)
	msgs.POST("/post", handlers.CreateMessage)
	msgs.POST("/reply", handlers.ReplyToMessage)
	msgs.POST("/read", handlers.ReadMessage)
	msgs.POST("/delete", handlers.DeleteMessage)

	return r
}

func corsMiddleware(allowedOrigin string) gin.HandlerFunc {
	return func(c *gin.Context) {
		c.Header("Access-Control-Allow-Origin", allowedOrigin)
		c.Header("Access-Control-Allow-Methods", "GET,HEAD,PUT,PATCH,POST,DELETE,OPTIONS")
		c.Header("Access-Control-Allow-Headers", "Authorization,Content-Type,Idempotency-Key")
		if c.Request.Method == http.MethodOptions {
			c.AbortWithStatus(http.StatusNoContent)
			return
		}
		c.Next()
	}
}
