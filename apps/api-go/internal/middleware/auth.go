package middleware

import (
	"net/http"
	"strings"

	"messagebox-api-go/internal/apierror"

	"github.com/gin-gonic/gin"
)

// Gin context keys for the authenticated user, set by RequireAuth
const (
	UserIDKey   = "userID"
	UsernameKey = "username"
)

func RequireAuth() gin.HandlerFunc {
	return func(c *gin.Context) {
		token, found := strings.CutPrefix(c.GetHeader("Authorization"), "Bearer ")
		if !found || token == "" {
			apierror.Send(c, http.StatusUnauthorized, "Access token required")
			return
		}
		claims, err := ParseToken(token)
		if err != nil || claims.Type == "refresh" {
			apierror.Send(c, http.StatusUnauthorized, "Invalid or expired token")
			return
		}
		user := FindTokenUser(claims)
		if user == nil {
			apierror.Send(c, http.StatusUnauthorized, "Authenticated user not found")
			return
		}
		c.Set(UserIDKey, user.ID)
		c.Set(UsernameKey, user.Username)
		c.Next()
	}
}
