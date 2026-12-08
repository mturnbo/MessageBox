package handlers

import (
	"errors"
	"testing"

	"golang.org/x/crypto/bcrypt"
)

// The dummy hash must be a real cost-12 bcrypt hash; an invalid one would make unknown-user logins return instantly
func TestDummyPasswordHashIsAFullCostBcryptHash(t *testing.T) {
	cost, err := bcrypt.Cost([]byte(dummyPasswordHash))
	if err != nil {
		t.Fatalf("dummy hash is not a valid bcrypt hash: %v", err)
	}
	if cost != 12 {
		t.Fatalf("cost = %d, want 12 to match the Node and Python password hashes", cost)
	}
	if err := bcrypt.CompareHashAndPassword([]byte(dummyPasswordHash), []byte("anything")); !errors.Is(err, bcrypt.ErrMismatchedHashAndPassword) {
		t.Fatalf("compare returned %v, want a mismatch after hashing", err)
	}
}
