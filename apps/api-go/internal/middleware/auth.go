package middleware

import (
	"messagebox-api-go/internal/apierror"
	"net/http"
	"os"
	"strings"

	"github.com/gin-gonic/gin"
)

func RequireAuth() gin.HandlerFunc {
	return func(c *gin.Context) {
		header := c.GetHeader("Authorization")
		if !strings.HasPrefix(header, "Bearer ") {
			apierror.Send(c, http.StatusUnauthorized, "Unauthorized")
			return
		}
		tokenStr := strings.TrimPrefix(header, "Bearer ")
		claims, err := ParseToken(tokenStr, os.Getenv("JWT_SECRET"))
		if err != nil || claims.Type == "refresh" {
			apierror.Send(c, http.StatusUnauthorized, "Unauthorized")
			return
		}
		c.Set("username", claims.Username)
		c.Next()
	}
}
