package main

import (
	"crypto/hmac"
	"crypto/sha256"
	"encoding/hex"
	"fmt"
	"strings"
)

const genesisHash = "0000000000000000000000000000000000000000000000000000000000000000"

type VerifyResult struct {
	ChainIntact     bool
	RecordsVerified int
	FirstBrokenSeq  int64 // 0 if chain is intact
}

// buildContent must remain byte-for-byte identical to the Node writer.
func buildContent(r AuditRow, prevHash string) string {
	return strings.Join([]string{
		r.EventID,
		r.CustomerID,
		r.EventType,
		fmt.Sprintf("%d", r.Units),
		r.OccurredAt,
		prevHash,
	}, "|")
}

func computeHMAC(content, secret string) string {
	mac := hmac.New(sha256.New, []byte(secret))
	mac.Write([]byte(content))
	return hex.EncodeToString(mac.Sum(nil))
}

// verifyChain validates links and signatures independently for every shard.
func verifyChain(rows []AuditRow, secret string) VerifyResult {
	prevByShard := make(map[int]string)

	for i, r := range rows {
		prevHash, ok := prevByShard[r.ChainShard]
		if !ok {
			prevHash = genesisHash
		}

		if r.PrevHash != prevHash {
			return VerifyResult{
				ChainIntact:     false,
				RecordsVerified: i,
				FirstBrokenSeq:  r.Seq,
			}
		}

		content := buildContent(r, prevHash)
		expected := computeHMAC(content, secret)
		if expected != r.ThisHash {
			return VerifyResult{
				ChainIntact:     false,
				RecordsVerified: i,
				FirstBrokenSeq:  r.Seq,
			}
		}

		prevByShard[r.ChainShard] = r.ThisHash
	}

	return VerifyResult{
		ChainIntact:     true,
		RecordsVerified: len(rows),
	}
}
