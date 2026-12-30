package main

import (
	"encoding/csv"
	"fmt"
	"io"
	"time"
)

// Booking is one use of a room. It ends the moment End comes, so another may start then.
type Booking struct {
	Room       string
	Start, End time.Time
}

// readBookings reads lines of room, start and end. An error names the line it is about.
func readBookings(source io.Reader) ([]Booking, error) {
	reader := csv.NewReader(source)
	reader.FieldsPerRecord = 3
	var bookings []Booking
	for {
		record, err := reader.Read()
		if err == io.EOF {
			return bookings, nil
		}
		if err != nil {
			return nil, err
		}
		line, _ := reader.FieldPos(0)
		start, err := time.Parse(time.RFC3339, record[1])
		if err != nil {
			return nil, fmt.Errorf("line %d: start %q is not a time", line, record[1])
		}
		end, err := time.Parse(time.RFC3339, record[2])
		if err != nil {
			return nil, fmt.Errorf("line %d: end %q is not a time", line, record[2])
		}
		if !end.After(start) {
			return nil, fmt.Errorf("line %d: the booking ends before it starts", line)
		}
		bookings = append(bookings, Booking{Room: record[0], Start: start, End: end})
	}
}
