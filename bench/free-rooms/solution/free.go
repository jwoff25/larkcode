package main

import (
	"sort"
	"time"
)

// freeGaps lists when each room is free between from and to, for at least the given length, by room and then time.
func freeGaps(bookings []Booking, from, to time.Time, least time.Duration) []Booking {
	sorted := append([]Booking(nil), bookings...)
	sort.Slice(sorted, func(i, j int) bool {
		if sorted[i].Room != sorted[j].Room {
			return sorted[i].Room < sorted[j].Room
		}
		return sorted[i].Start.Before(sorted[j].Start)
	})
	var gaps []Booking
	add := func(room string, start, end time.Time) {
		if end.After(start) && end.Sub(start) >= least {
			gaps = append(gaps, Booking{Room: room, Start: start, End: end})
		}
	}
	for i := 0; i < len(sorted); {
		room, free := sorted[i].Room, from
		for ; i < len(sorted) && sorted[i].Room == room; i++ {
			start := sorted[i].Start
			if start.After(to) {
				start = to
			}
			add(room, free, start)
			if sorted[i].End.After(free) {
				free = sorted[i].End
			}
		}
		add(room, free, to)
	}
	return gaps
}
