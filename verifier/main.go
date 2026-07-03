package main

import (
	"context"
	"flag"
	"fmt"
	"os"
)

func main() {
	dsn        := flag.String("dsn", "", "PostgreSQL DSN (required)")
	secret     := flag.String("secret", "", "AUDIT_HMAC_SECRET (required)")
	customerID := flag.String("customer-id", "", "Optional: verify only this customer UUID")
	flag.Parse()

	if *dsn == "" || *secret == "" {
		fmt.Fprintln(os.Stderr, "usage: verifier --dsn <dsn> --secret <secret> [--customer-id <uuid>]")
		os.Exit(1)
	}

	ctx := context.Background()

	// Always validate the global chain; customer ID narrows reporting, not integrity.
	rows, err := fetchRows(ctx, *dsn, "")
	if err != nil {
		fmt.Fprintf(os.Stderr, "ERROR: %v\n", err)
		os.Exit(1)
	}

	if len(rows) == 0 {
		fmt.Println("OK  0 records verified. Audit log is empty.")
		os.Exit(0)
	}

	result := verifyChain(rows, *secret)

	if result.ChainIntact {
		if *customerID != "" {
			matching := 0
			for _, row := range rows {
				if row.CustomerID == *customerID {
					matching++
				}
			}
			fmt.Printf("OK  %d matching records verified. Audit chains intact (%d total records checked).\n",
				matching, result.RecordsVerified)
			os.Exit(0)
		}

		fmt.Printf("OK  %d records verified. Audit chains intact.\n", result.RecordsVerified)
		os.Exit(0)
	} else {
		fmt.Printf("TAMPERED  First broken record: seq=%d  (%d records verified before break)\n",
			result.FirstBrokenSeq, result.RecordsVerified)
		os.Exit(1)
	}
}
