package middleware

import (
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"strconv"
	"time"

	"messagebox-api-go/internal/database"
	"messagebox-api-go/internal/models"

	"github.com/golang-jwt/jwt/v5"
)

// Claims match the Node and Python APIs: sub is the user id, and pwd_fp revokes tokens when the password changes
type Claims struct {
	PasswordFingerprint string `json:"pwd_fp"`
	Type                string `json:"type,omitempty"`
	jwt.RegisteredClaims
}

// TokenSettings are the signing settings for every token, set once at startup with ConfigureTokens
type TokenSettings struct {
	Secret            string
	Issuer            string
	Audience          string
	AccessExpiration  string
	RefreshExpiration string
}

var settings TokenSettings

func init() {
	// Node and Python write aud as a plain string, so Go does too
	jwt.MarshalSingleStringAsArray = false
}

func ConfigureTokens(s TokenSettings) {
	settings = s
}

func PasswordFingerprint(passwordHash string) string {
	sum := sha256.Sum256([]byte(passwordHash))
	return hex.EncodeToString(sum[:])[:16]
}

func CreateAccessToken(user models.User) (string, error) {
	return createToken(user, "", lifetime(settings.AccessExpiration, time.Hour))
}

func CreateRefreshToken(user models.User) (string, error) {
	return createToken(user, "refresh", RefreshTokenLifetime())
}

// RefreshTokenLifetime is how long a refresh token, and the cookie holding it, stays valid
func RefreshTokenLifetime() time.Duration {
	return lifetime(settings.RefreshExpiration, 168*time.Hour)
}

func lifetime(expiration string, fallback time.Duration) time.Duration {
	parsed, err := time.ParseDuration(expiration)
	if err != nil {
		return fallback
	}
	return parsed
}

func createToken(user models.User, tokenType string, lifetime time.Duration) (string, error) {
	claims := Claims{
		PasswordFingerprint: PasswordFingerprint(user.PasswordHash),
		Type:                tokenType,
		RegisteredClaims: jwt.RegisteredClaims{
			Subject:   strconv.FormatUint(uint64(user.ID), 10),
			Issuer:    settings.Issuer,
			Audience:  jwt.ClaimStrings{settings.Audience},
			ExpiresAt: jwt.NewNumericDate(time.Now().Add(lifetime)),
		},
	}
	return jwt.NewWithClaims(jwt.SigningMethodHS256, claims).SignedString([]byte(settings.Secret))
}

// ParseToken accepts only HS256 tokens from our issuer and audience that carry exp and sub
func ParseToken(tokenStr string) (*Claims, error) {
	claims := &Claims{}
	_, err := jwt.ParseWithClaims(
		tokenStr,
		claims,
		func(*jwt.Token) (any, error) { return []byte(settings.Secret), nil },
		jwt.WithValidMethods([]string{jwt.SigningMethodHS256.Alg()}),
		jwt.WithIssuer(settings.Issuer),
		jwt.WithAudience(settings.Audience),
		jwt.WithExpirationRequired(),
	)
	if err != nil {
		return nil, err
	}
	if claims.Subject == "" {
		return nil, errors.New("token has no subject")
	}
	return claims, nil
}

// FindTokenUser returns the token's user, or nil if the account is gone or its password changed since the token was issued
func FindTokenUser(claims *Claims) *models.User {
	userID, err := strconv.ParseUint(claims.Subject, 10, 64)
	if err != nil {
		return nil
	}
	var user models.User
	if err := database.DB.First(&user, userID).Error; err != nil {
		return nil
	}
	if claims.PasswordFingerprint != PasswordFingerprint(user.PasswordHash) {
		return nil
	}
	return &user
}
