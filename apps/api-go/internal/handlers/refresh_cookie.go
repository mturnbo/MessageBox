package handlers

import (
	"net/http"

	"messagebox-api-go/internal/middleware"

	"github.com/gin-gonic/gin"
)

// The refresh token lives only in an httpOnly cookie, so page scripts can never read it (same as Node and Python)
const (
	refreshCookieName = "mb_refresh_token"
	refreshCookiePath = "/v1/auth/refresh"
)

func setRefreshCookie(c *gin.Context, refreshToken string) {
	writeRefreshCookie(c, refreshToken, int(middleware.RefreshTokenLifetime().Seconds()))
}

func clearRefreshCookie(c *gin.Context) {
	writeRefreshCookie(c, "", -1)
}

func writeRefreshCookie(c *gin.Context, value string, maxAge int) {
	http.SetCookie(c.Writer, &http.Cookie{
		Name:     refreshCookieName,
		Value:    value,
		Path:     refreshCookiePath,
		MaxAge:   maxAge,
		Secure:   true,
		HttpOnly: true,
		SameSite: http.SameSiteStrictMode,
	})
}
