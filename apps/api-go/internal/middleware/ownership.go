package middleware

import (
	"net/http"
	"strconv"

	"messagebox-api-go/internal/apierror"

	"github.com/gin-gonic/gin"
)

// ClaimedID returns the user id the caller put in the request, or false when it is missing or not a number
type ClaimedID func(c *gin.Context) (uint, bool)

// RequireOwnership returns 403 unless the claimed id is the authenticated user's id, like Node requireOwnership
func RequireOwnership(claimed ClaimedID) gin.HandlerFunc {
	return func(c *gin.Context) {
		id, ok := claimed(c)
		if !ok || id != c.GetUint(UserIDKey) {
			apierror.Send(c, http.StatusForbidden, "Forbidden")
			return
		}
		c.Next()
	}
}

func QueryID(name string) ClaimedID {
	return func(c *gin.Context) (uint, bool) {
		return parseID(c.Query(name))
	}
}

func ParamID(name string) ClaimedID {
	return func(c *gin.Context) (uint, bool) {
		return parseID(c.Param(name))
	}
}

func parseID(text string) (uint, bool) {
	value, err := strconv.ParseUint(text, 10, 64)
	if err != nil || value == 0 {
		return 0, false
	}
	return uint(value), true
}
