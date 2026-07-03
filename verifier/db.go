package main

import (
	"context"
	"fmt"

	"github.com/jackc/pgx/v5"
)

// AuditRow contains only fields covered by the chain signature.
type AuditRow struct {
	Seq        int64
	ChainShard int
	EventID    string
	CustomerID string
	EventType  string
	Units      int
	OccurredAt string
	PrevHash   string
	ThisHash   string
}

const legacyChainShard = -1

// fetchRows returns all chains in deterministic verification order.
func fetchRows(ctx context.Context, dsn string, customerID string) ([]AuditRow, error) {
	conn, err := pgx.Connect(ctx, dsn)
	if err != nil {
		return nil, fmt.Errorf("connect: %w", err)
	}
	defer conn.Close(ctx)

	// Formatting in SQL avoids timestamp differences between Go and Node.
	rows, err := conn.Query(ctx,
		`SELECT seq, COALESCE(chain_shard, -1), event_id, customer_id, event_type, units,
		        to_char(occurred_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
		        prev_hash, this_hash
		   FROM audit_log
		  ORDER BY COALESCE(chain_shard, -1), seq ASC`,
	)
	if err != nil {
		return nil, fmt.Errorf("query: %w", err)
	}
	defer rows.Close()

	var result []AuditRow
	for rows.Next() {
		var r AuditRow
		if err := rows.Scan(
			&r.Seq, &r.ChainShard, &r.EventID, &r.CustomerID, &r.EventType,
			&r.Units, &r.OccurredAt, &r.PrevHash, &r.ThisHash,
		); err != nil {
			return nil, fmt.Errorf("scan: %w", err)
		}
		result = append(result, r)
	}
	return result, rows.Err()
}
