package main

import (
	"crypto/ecdsa"
	"crypto/sha256"
	"crypto/x509"
	"encoding/base64"
	"encoding/pem"
	"fmt"
	"os"

	v1 "github.com/tektoncd/pipeline/pkg/apis/pipeline/v1"
	"sigs.k8s.io/yaml"
)

func main() {
	if err := run(); err != nil {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(1)
	}
}

func run() error {
	if len(os.Args) != 2 && len(os.Args) != 3 {
		return fmt.Errorf("usage: tekton-signature MANIFEST [PUBLIC_KEY]")
	}
	manifest, err := os.ReadFile(os.Args[1])
	if err != nil {
		return err
	}
	var task v1.Task
	if err := yaml.UnmarshalStrict(manifest, &task); err != nil {
		return err
	}
	if task.APIVersion != "tekton.dev/v1" || task.Kind != "Task" {
		return fmt.Errorf("expected a tekton.dev/v1 Task")
	}
	checksum, err := task.Checksum()
	if err != nil {
		return err
	}
	if len(os.Args) == 2 {
		fmt.Printf("%x\n", checksum)
		return nil
	}
	pub, err := os.ReadFile(os.Args[2])
	if err != nil {
		return err
	}
	block, _ := pem.Decode(pub)
	if block == nil {
		return fmt.Errorf("invalid public key PEM")
	}
	key, err := x509.ParsePKIXPublicKey(block.Bytes)
	if err != nil {
		return err
	}
	publicKey, ok := key.(*ecdsa.PublicKey)
	if !ok {
		return fmt.Errorf("expected an ECDSA public key")
	}
	signature, err := base64.StdEncoding.DecodeString(task.Annotations["tekton.dev/signature"])
	if err != nil {
		return err
	}
	digest := sha256.Sum256(checksum)
	if !ecdsa.VerifyASN1(publicKey, digest[:], signature) {
		return fmt.Errorf("Tekton task signature is missing or invalid")
	}
	fmt.Println("Tekton task signature verified")
	return nil
}
