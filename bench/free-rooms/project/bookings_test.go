package main

import (
	"strings"
	"testing"
)

func TestReadBookings(t *testing.T) {
	bookings, err := readBookings(strings.NewReader("\"Hall, east\",2026-03-01T09:00:00Z,2026-03-01T10:00:00Z\n"))
	if err != nil {
		t.Fatal(err)
	}
	if len(bookings) != 1 || bookings[0].Room != "Hall, east" {
		t.Errorf("got %v", bookings)
	}
}

func TestReadBookingsNamesTheLine(t *testing.T) {
	_, err := readBookings(strings.NewReader("A,2026-03-01T09:00:00Z,2026-03-01T10:00:00Z\nA,soon,later\n"))
	if err == nil || !strings.Contains(err.Error(), "line 2") {
		t.Errorf("got %v", err)
	}
}
