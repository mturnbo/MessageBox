package models

import (
	"encoding/json"
	"testing"
)

func TestTableNames(t *testing.T) {
	cases := []struct {
		model interface{ TableName() string }
		want  string
	}{
		{User{}, "users"},
		{Message{}, "messages"},
		{Thread{}, "threads"},
		{ThreadMessage{}, "thread_messages"},
	}
	for _, tc := range cases {
		if got := tc.model.TableName(); got != tc.want {
			t.Errorf("TableName() = %q, want %q", got, tc.want)
		}
	}
}

func TestIDAcceptsNumbersAndNumericStrings(t *testing.T) {
	cases := map[string]ID{`5`: 5, `"5"`: 5, `null`: 0, `0`: 0}
	for input, want := range cases {
		var id ID
		if err := json.Unmarshal([]byte(input), &id); err != nil || id != want {
			t.Errorf("%s: got %d, %v; want %d", input, id, err, want)
		}
	}
}

func TestIDRejectsNonIntegerValues(t *testing.T) {
	for _, input := range []string{`""`, `"abc"`, `"5abc"`, `-1`, `"-1"`, `1.5`, `true`, `[5]`, `{}`, `18446744073709551616`, `"18446744073709551616"`} {
		var id ID
		if err := json.Unmarshal([]byte(input), &id); err == nil {
			t.Errorf("%s: got %d, want an error", input, id)
		}
	}
}
