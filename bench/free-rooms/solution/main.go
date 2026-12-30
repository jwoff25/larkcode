// Command rooms answers questions about the bookings of a building's rooms.
package main

import (
	"encoding/csv"
	"flag"
	"fmt"
	"io"
	"os"
	"time"
)

const usage = "usage: rooms count FILE\n       rooms free --from TIME --to TIME [--min LENGTH] FILE"

func main() {
	os.Exit(run(os.Args[1:], os.Stdout, os.Stderr))
}

// run carries out a command and returns the exit code: 1 for a file it can't use, 2 for a wrong call.
func run(args []string, stdout, stderr io.Writer) int {
	switch {
	case len(args) == 2 && args[0] == "count":
		bookings, ok := load(args[1], stderr)
		if !ok {
			return 1
		}
		fmt.Fprintln(stdout, len(bookings))
		return 0
	case len(args) > 0 && args[0] == "free":
		return runFree(args[1:], stdout, stderr)
	}
	fmt.Fprintln(stderr, usage)
	return 2
}

func load(path string, stderr io.Writer) ([]Booking, bool) {
	file, err := os.Open(path)
	if err != nil {
		fmt.Fprintln(stderr, err)
		return nil, false
	}
	defer file.Close()
	bookings, err := readBookings(file)
	if err != nil {
		fmt.Fprintf(stderr, "%s: %v\n", path, err)
		return nil, false
	}
	return bookings, true
}

func runFree(args []string, stdout, stderr io.Writer) int {
	flags := flag.NewFlagSet("free", flag.ContinueOnError)
	flags.SetOutput(stderr)
	from := flags.String("from", "", "start of the period")
	to := flags.String("to", "", "end of the period")
	least := flags.Duration("min", 0, "shortest gap to print")
	if err := flags.Parse(args); err != nil {
		return 2
	}
	start, startErr := time.Parse(time.RFC3339, *from)
	end, endErr := time.Parse(time.RFC3339, *to)
	if startErr != nil || endErr != nil || !end.After(start) || *least < 0 || flags.NArg() != 1 {
		fmt.Fprintln(stderr, usage)
		return 2
	}
	bookings, ok := load(flags.Arg(0), stderr)
	if !ok {
		return 1
	}
	out := csv.NewWriter(stdout)
	for _, gap := range freeGaps(bookings, start, end, *least) {
		out.Write([]string{gap.Room, gap.Start.UTC().Format(time.RFC3339), gap.End.UTC().Format(time.RFC3339)})
	}
	out.Flush()
	return 0
}
