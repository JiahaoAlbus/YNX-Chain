package main

import (
	"context"
	"encoding/json"
	"flag"
	"github.com/JiahaoAlbus/YNX-Chain/internal/cloud"
	"os"
)

func main() {
	binary := flag.String("binary", "", "existing OCI CLI executable absolute path")
	socket := flag.String("socket", "", "existing selected OCI Unix socket absolute path")
	image := flag.String("image", "", "already present immutable sha256 image ID")
	flag.Parse()
	r, err := cloud.CheckIDEExistingOCI(context.Background(), *binary, *socket, *image)
	if json.NewEncoder(os.Stdout).Encode(r) != nil {
		os.Exit(1)
	}
	if err != nil {
		os.Exit(2)
	}
}
