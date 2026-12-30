// Command rooms answers questions about the bookings of a building's rooms.
package main

import (
	"fmt"
	"io"
	"os"
)

const usage = "usage: rooms count FILE"

func main() {
	os.Exit(run(os.Args[1:], os.Stdout, os.Stderr))
}

// run carries out a command and returns the exit code: 1 for a file it can't use, 2 for a wrong call.
func run(args []string, stdout, stderr io.Writer) int {
	if len(args) != 2 || args[0] != "count" {
		fmt.Fprintln(stderr, usage)
		return 2
	}
	file, err := os.Open(args[1])
	if err != nil {
		fmt.Fprintln(stderr, err)
		return 1
	}
	defer file.Close()
	bookings, err := readBookings(file)
	if err != nil {
		fmt.Fprintf(stderr, "%s: %v\n", args[1], err)
		return 1
	}
	fmt.Fprintln(stdout, len(bookings))
	return 0
}
