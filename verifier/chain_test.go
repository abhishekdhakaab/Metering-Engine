package main

import "testing"

func TestVerifyChainClean(t *testing.T) {
	secret := "test-secret"

	first := AuditRow{
		Seq:        1,
		EventID:    "event-1",
		CustomerID: "customer-1",
		EventType:  "api_call",
		Units:      3,
		OccurredAt: "2026-05-15T20:54:00.000Z",
		PrevHash:   genesisHash,
	}
	first.ThisHash = computeHMAC(buildContent(first, first.PrevHash), secret)

	second := AuditRow{
		Seq:        2,
		EventID:    "event-2",
		CustomerID: "customer-1",
		EventType:  "api_call",
		Units:      4,
		OccurredAt: "2026-05-15T20:55:00.000Z",
		PrevHash:   first.ThisHash,
	}
	second.ThisHash = computeHMAC(buildContent(second, second.PrevHash), secret)

	result := verifyChain([]AuditRow{first, second}, secret)
	if !result.ChainIntact || result.RecordsVerified != 2 {
		t.Fatalf("expected clean chain, got %+v", result)
	}
}

func TestVerifyChainDetectsTamper(t *testing.T) {
	secret := "test-secret"

	row := AuditRow{
		Seq:        1,
		EventID:    "event-1",
		CustomerID: "customer-1",
		EventType:  "api_call",
		Units:      3,
		OccurredAt: "2026-05-15T20:54:00.000Z",
		PrevHash:   genesisHash,
	}
	row.ThisHash = computeHMAC(buildContent(row, row.PrevHash), secret)
	row.Units = 999

	result := verifyChain([]AuditRow{row}, secret)
	if result.ChainIntact || result.FirstBrokenSeq != 1 {
		t.Fatalf("expected tamper at seq=1, got %+v", result)
	}
}
