// Package apierror writes errors in the envelope shared by the Node and Python APIs:
// { "error": { "message": "...", "details": [...], "requestId": "..." } }
package apierror

import (
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"reflect"
	"strings"

	"github.com/gin-gonic/gin"
	"github.com/gin-gonic/gin/binding"
	"github.com/go-playground/validator/v10"
)

// RequestIDKey is the gin context key where the request-ID middleware stores the request's id
const RequestIDKey = "requestId"

// Send aborts the request with status and the error envelope; details are omitted when empty
func Send(c *gin.Context, status int, message string, details ...string) {
	body := gin.H{"message": message}
	if len(details) > 0 {
		body["details"] = details
	}
	if requestID := c.GetString(RequestIDKey); requestID != "" {
		body["requestId"] = requestID
	}
	c.AbortWithStatusJSON(status, gin.H{"error": body})
}

// Validation sends 400 "Validation error" with one detail per failed field, like the Python API
func Validation(c *gin.Context, err error) {
	Send(c, http.StatusBadRequest, "Validation error", validationDetails(err)...)
}

func validationDetails(err error) []string {
	var fieldErrors validator.ValidationErrors
	if errors.As(err, &fieldErrors) {
		details := make([]string, 0, len(fieldErrors))
		for _, fe := range fieldErrors {
			details = append(details, fmt.Sprintf("%s: %s", fieldPath(fe.Namespace()), describe(fe)))
		}
		return details
	}
	var typeErr *json.UnmarshalTypeError
	if errors.As(err, &typeErr) {
		return []string{fmt.Sprintf("%s: %s", typeErr.Field, describeType(typeErr.Type))}
	}
	return []string{"body: invalid JSON"}
}

// fieldPath drops the Go struct name from the validator namespace ("createUserRequest.email" -> "email")
func fieldPath(namespace string) string {
	if _, path, found := strings.Cut(namespace, "."); found {
		return path
	}
	return namespace
}

func describe(fe validator.FieldError) string {
	switch fe.Tag() {
	case "required":
		return "is required"
	case "email":
		return "must be a valid email address"
	case "min":
		return "must be at least " + fe.Param() + " characters"
	case "max":
		return "must be at most " + fe.Param() + " characters"
	case "maxbytes":
		return "must be at most " + fe.Param() + " bytes"
	case "username":
		return "must not be numeric or contain @"
	default:
		return "failed " + fe.Tag() + " validation"
	}
}

// describeType names the expected JSON type; a Go struct name would mean nothing to the client
func describeType(expected reflect.Type) string {
	for expected.Kind() == reflect.Pointer {
		expected = expected.Elem()
	}
	if expected.Kind() == reflect.Struct || expected.Kind() == reflect.Map {
		return "must be an object"
	}
	return "must be a " + expected.String()
}

// UseJSONFieldNames makes validation details name fields as clients send them (email, not Email)
func UseJSONFieldNames() {
	engine, ok := binding.Validator.Engine().(*validator.Validate)
	if !ok {
		return
	}
	engine.RegisterTagNameFunc(func(field reflect.StructField) string {
		name, _, _ := strings.Cut(field.Tag.Get("json"), ",")
		if name == "" || name == "-" {
			return field.Name
		}
		return name
	})
}
