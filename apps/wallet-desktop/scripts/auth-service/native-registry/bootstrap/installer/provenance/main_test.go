package main

import (
	"os"
	"testing"
	"time"
)

func TestOfficialSources(t *testing.T) {
	src, dir := os.Getenv("PUBLIC_SOURCES"), os.Getenv("PUBLIC_PGP")
	if src == "" || dir == "" {
		t.Fatal("provide both independent public inputs")
	}
	for _, rel := range []release{node, ssl} {
		t.Run(rel.Name, func(t *testing.T) {
			if _, err := check(rel, src, dir); err != nil {
				t.Fatal(err)
			}
			body := read(src, rel.Name, 100<<20)
			if rel == node {
				body = read(dir, "SHASUMS256.txt", 1<<20)
			}
			cert := read(dir, rel.Certificate, 1<<20)
			signature := read(dir, rel.Signature, 1<<16)
			wrong := node
			if rel == node {
				wrong = ssl
			}
			if _, err := verify(rel, read(dir, wrong.Certificate, 1<<20), signature, body, time.Now()); err == nil {
				t.Fatal("wrong release authority")
			}
			if _, err := verify(rel, cert, signature, body, time.Unix(1, 0)); err == nil {
				t.Fatal("future release")
			}
			body[len(body)/2] ^= 1
			if _, err := verify(rel, cert, signature, body, time.Now()); err == nil {
				t.Fatal("modified release")
			}
		})
	}
}
