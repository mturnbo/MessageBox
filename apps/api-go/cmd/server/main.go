// apps/api-go/cmd/server/main.go
package main

import (
	"log"
	"os"

	"messagebox-api-go/internal/config"
	"messagebox-api-go/internal/database"
	"messagebox-api-go/internal/server"

	"github.com/joho/godotenv"
)

func main() {
	_ = godotenv.Load()

	cfg, err := config.Load()
	if err != nil {
		os.Exit(1)
	}

	if err := database.Connect(cfg); err != nil {
		log.Fatalf("[DATABASE] %v", err)
	}

	r := server.New(cfg)

	log.Printf("[SERVER] Listening on :%s", cfg.ServerPort)
	if err := r.Run(":" + cfg.ServerPort); err != nil {
		log.Fatalf("[SERVER] %v", err)
	}
}
