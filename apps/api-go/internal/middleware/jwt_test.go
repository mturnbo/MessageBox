package middleware

import (
	"encoding/base64"
	"encoding/json"
	"strconv"
	"strings"
	"testing"
	"time"

	"messagebox-api-go/internal/database"
	"messagebox-api-go/internal/models"

	"github.com/golang-jwt/jwt/v5"
	"gorm.io/driver/sqlite"
	"gorm.io/gorm"
)

var testSettings = TokenSettings{
	Secret:            "test-jwt-secret",
	Issuer:            "messagebox-api-go",
	Audience:          "messagebox",
	AccessExpiration:  "1h",
	RefreshExpiration: "168h",
}

// setupTokens configures signing and an in-memory database holding one user
func setupTokens(t *testing.T) models.User {
	t.Helper()
	ConfigureTokens(testSettings)
	db, err := gorm.Open(sqlite.Open(":memory:"), &gorm.Config{})
	if err != nil {
		t.Fatalf("open db: %v", err)
	}
	if err := db.AutoMigrate(&models.User{}); err != nil {
		t.Fatalf("migrate: %v", err)
	}
	database.DB = db
	user := models.User{Username: "alice", Email: "alice@example.com", PasswordHash: "$2a$10$hash", FirstName: "A", LastName: "B"}
	if err := db.Create(&user).Error; err != nil {
		t.Fatalf("create user: %v", err)
	}
	return user
}

// payload decodes a token's claims without verifying it, to check exactly what was signed
func payload(t *testing.T, token string) map[string]any {
	t.Helper()
	parts := strings.Split(token, ".")
	raw, err := base64.RawURLEncoding.DecodeString(parts[1])
	if err != nil {
		t.Fatalf("decode payload: %v", err)
	}
	var claims map[string]any
	if err := json.Unmarshal(raw, &claims); err != nil {
		t.Fatalf("unmarshal payload: %v", err)
	}
	return claims
}

func sign(t *testing.T, method jwt.SigningMethod, claims jwt.MapClaims, key any) string {
	t.Helper()
	token, err := jwt.NewWithClaims(method, claims).SignedString(key)
	if err != nil {
		t.Fatalf("sign: %v", err)
	}
	return token
}

// nodeStyleClaims are the claims the Node and Python APIs sign, with aud as a plain string
func nodeStyleClaims(user models.User) jwt.MapClaims {
	return jwt.MapClaims{
		"sub":    strconv.FormatUint(uint64(user.ID), 10),
		"pwd_fp": PasswordFingerprint(user.PasswordHash),
		"iss":    testSettings.Issuer,
		"aud":    testSettings.Audience,
		"exp":    time.Now().Add(time.Hour).Unix(),
	}
}

func TestPasswordFingerprintMatchesNodeAndPython(t *testing.T) {
	// sha256("$2a$10$hash") truncated to 16 hex characters, as in Node token.js and Python password.py
	if got := PasswordFingerprint("$2a$10$hash"); got != "f343d60be8478513" {
		t.Fatalf("fingerprint = %s", got)
	}
}

func TestAccessTokenCarriesUserIDFingerprintIssuerAndAudience(t *testing.T) {
	user := setupTokens(t)

	token, err := CreateAccessToken(user)
	if err != nil {
		t.Fatalf("create: %v", err)
	}

	claims := payload(t, token)
	if claims["sub"] != strconv.FormatUint(uint64(user.ID), 10) {
		t.Errorf("sub = %v, want the user id", claims["sub"])
	}
	if claims["pwd_fp"] != PasswordFingerprint(user.PasswordHash) {
		t.Errorf("pwd_fp = %v", claims["pwd_fp"])
	}
	if claims["iss"] != "messagebox-api-go" || claims["aud"] != "messagebox" {
		t.Errorf("iss = %v, aud = %v; aud must be a plain string like Node and Python", claims["iss"], claims["aud"])
	}
	if _, ok := claims["type"]; ok {
		t.Errorf("access token has type %v", claims["type"])
	}
	if _, ok := claims["exp"]; !ok {
		t.Error("access token has no exp")
	}
}

func TestRefreshTokenHasRefreshType(t *testing.T) {
	user := setupTokens(t)

	token, _ := CreateRefreshToken(user)
	claims, err := ParseToken(token)

	if err != nil {
		t.Fatalf("parse: %v", err)
	}
	if claims.Type != "refresh" {
		t.Errorf("type = %q, want refresh", claims.Type)
	}
}

func TestParseTokenAcceptsATokenSignedLikeNodeAndPython(t *testing.T) {
	user := setupTokens(t)
	token := sign(t, jwt.SigningMethodHS256, nodeStyleClaims(user), []byte(testSettings.Secret))

	claims, err := ParseToken(token)

	if err != nil {
		t.Fatalf("parse: %v", err)
	}
	if FindTokenUser(claims) == nil {
		t.Fatal("expected the token's user")
	}
}

func TestParseTokenRejects(t *testing.T) {
	user := setupTokens(t)
	without := func(key string) jwt.MapClaims {
		claims := nodeStyleClaims(user)
		delete(claims, key)
		return claims
	}
	with := func(key string, value any) jwt.MapClaims {
		claims := nodeStyleClaims(user)
		claims[key] = value
		return claims
	}
	secret := []byte(testSettings.Secret)

	cases := map[string]string{
		"wrong secret":   sign(t, jwt.SigningMethodHS256, nodeStyleClaims(user), []byte("other-secret")),
		"expired":        sign(t, jwt.SigningMethodHS256, with("exp", time.Now().Add(-time.Minute).Unix()), secret),
		"no exp":         sign(t, jwt.SigningMethodHS256, without("exp"), secret),
		"no sub":         sign(t, jwt.SigningMethodHS256, without("sub"), secret),
		"wrong issuer":   sign(t, jwt.SigningMethodHS256, with("iss", "messagebox-api-node"), secret),
		"no issuer":      sign(t, jwt.SigningMethodHS256, without("iss"), secret),
		"wrong audience": sign(t, jwt.SigningMethodHS256, with("aud", "someone-else"), secret),
		"HS512":          sign(t, jwt.SigningMethodHS512, nodeStyleClaims(user), secret),
		"alg none":       sign(t, jwt.SigningMethodNone, nodeStyleClaims(user), jwt.UnsafeAllowNoneSignatureType),
		"malformed":      "not.a.jwt",
	}
	for name, token := range cases {
		t.Run(name, func(t *testing.T) {
			if _, err := ParseToken(token); err == nil {
				t.Fatal("expected an error")
			}
		})
	}
}

func TestFindTokenUserRejectsAChangedPassword(t *testing.T) {
	user := setupTokens(t)
	token, _ := CreateAccessToken(user)
	database.DB.Model(&user).Update("password_hash", "$2a$10$new-hash")

	claims, _ := ParseToken(token)

	if FindTokenUser(claims) != nil {
		t.Fatal("a token issued before a password change must be rejected")
	}
}

func TestFindTokenUserRejectsADeletedUser(t *testing.T) {
	user := setupTokens(t)
	token, _ := CreateAccessToken(user)
	database.DB.Delete(&user)

	claims, _ := ParseToken(token)

	if FindTokenUser(claims) != nil {
		t.Fatal("a deleted user's token must be rejected")
	}
}

func TestFindTokenUserRejectsANonNumericSubject(t *testing.T) {
	user := setupTokens(t)
	token := sign(t, jwt.SigningMethodHS256, func() jwt.MapClaims {
		claims := nodeStyleClaims(user)
		claims["sub"] = "alice"
		return claims
	}(), []byte(testSettings.Secret))

	claims, err := ParseToken(token)
	if err != nil {
		t.Fatalf("parse: %v", err)
	}
	if FindTokenUser(claims) != nil {
		t.Fatal("a username subject from the old Go tokens must be rejected")
	}
}
