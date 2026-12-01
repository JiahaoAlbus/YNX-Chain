package chain

import (
	"bytes"
	"encoding/binary"
	"encoding/hex"
	"errors"
	"fmt"
	"maps"
	"math/big"
	"math/bits"
	"slices"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"
)

type evmStaticResult struct {
	EncodedResult string
	StepCount     int
}

// dynamicBytesReturn uses the canonical lowercase hex produced by the interpreter.
func (result evmStaticResult) dynamicBytesReturn() string {
	const prefix = len("0x")
	const headerEnd = prefix + 2*abiDynamicHeaderBytes
	encoded := result.EncodedResult
	if len(encoded) <= prefix {
		return ""
	}
	if len(encoded) < headerEnd {
		return encoded
	}
	var header [abiDynamicHeaderBytes]byte
	if _, err := hex.Decode(header[:], []byte(encoded[prefix:headerEnd])); err != nil {
		return ""
	}
	tail := encoded[headerEnd:]
	size, ok := abiDynamicBytesSize(header[:], hex.DecodedLen(len(tail)))
	if !ok {
		return encoded
	}
	end := hex.EncodedLen(size)
	if strings.Count(tail[end:], "0") != len(tail)-end {
		return encoded
	}
	return "0x" + tail[:end]
}

// dynamicStringReturn formats canonical hex produced by the static interpreter.
func (result evmStaticResult) dynamicStringReturn() string {
	const prefix = len("0x")
	const headerEnd = prefix + 2*abiDynamicHeaderBytes
	encoded := result.EncodedResult
	if len(encoded) <= headerEnd+2*32 {
		return decodeContractReturn(encoded, []string{"string"})
	}
	var header [abiDynamicHeaderBytes]byte
	if _, err := hex.Decode(header[:], []byte(encoded[prefix:headerEnd])); err != nil {
		return ""
	}
	tail := encoded[headerEnd:]
	size, ok := abiDynamicBytesSize(header[:], hex.DecodedLen(len(tail)))
	if !ok {
		return encoded
	}
	end := hex.EncodedLen(size)
	if strings.Count(tail[end:], "0") != len(tail)-end {
		return encoded
	}

	// Decode into the returned string's storage without retaining a full ABI buffer.
	var text strings.Builder
	text.Grow(size)
	var chunk [256]byte
	for remaining := tail[:end]; len(remaining) > 0; {
		n := min(len(remaining), hex.EncodedLen(len(chunk)))
		written, err := hex.Decode(chunk[:], []byte(remaining[:n]))
		if err != nil {
			return ""
		}
		text.Write(chunk[:written])
		remaining = remaining[n:]
	}
	value := text.String()
	if !utf8.ValidString(value) {
		return encoded
	}
	return value
}

var errEVMIDEInvalidOpcode = errors.New("local IDE execution halted on INVALID opcode")
var errEVMStepLimit = errors.New("local EVM subset exceeded step limit")
var errEVMExecutionReverted = errors.New("local EVM subset execution reverted")
var errEVMIDEActiveMemoryLimit = errors.New("MSIZE exceeds local IDE memory limit")
var errEVMReturnDataBounds = errors.New("RETURNDATACOPY range exceeds empty return data")
var errEVMIDEExternalCodeCopyLimit = errors.New("EXTCODECOPY range exceeds local IDE memory limit")
var errEVMIDEExternalCodeUnavailable = errors.New("external contract code is unavailable in local IDE preview")
var errEVMStaticAddressUnavailable = errors.New("static contract address context unavailable")
var errEVMStaticCallerUnavailable = errors.New("static caller context unavailable")
var errEVMStaticBlockTimeUnavailable = errors.New("static block timestamp context unavailable")
var errEVMStaticChainIDUnavailable = errors.New("static chain ID context unavailable")

// IDEStaticRevertError carries bounded return data from a local IDE call.
type IDEStaticRevertError struct {
	Data   string
	reason string
}

func (e *IDEStaticRevertError) Error() string {
	if e.reason == "" {
		return errEVMExecutionReverted.Error()
	}
	return errEVMExecutionReverted.Error() + ": " + e.reason
}

func (e *IDEStaticRevertError) Unwrap() error { return errEVMExecutionReverted }

type evmStateTransitionResult struct {
	EncodedResult string
	StepCount     int
	StorageWrites []StorageWrite
	Logs          []ExecutionLog
	LogCount      int
	Storage       map[string]string
}

// decodeEVMInput uses the caller's scratch buffer for common inputs.
func decodeEVMInput(value string, scratch []byte) ([]byte, error) {
	digits := strings.TrimPrefix(value, "0x")
	if hex.DecodedLen(len(digits)) > len(scratch) {
		return hex.DecodeString(digits)
	}
	n, err := hex.Decode(scratch, []byte(digits))
	return scratch[:n], err
}

func runStaticEVMSubset(deployedBytecode, callDataHex string, storage map[string]string, allowIDEOpcodes bool) (evmStaticResult, error) {
	return runStaticEVMSubsetWithCaller(deployedBytecode, callDataHex, storage, nil, allowIDEOpcodes)
}

func runStaticEVMSubsetWithCaller(deployedBytecode, callDataHex string, storage map[string]string, caller *big.Int, allowIDEOpcodes bool) (evmStaticResult, error) {
	vm := evmSubsetVM{storage: storage, caller: caller, allowIDEOpcodes: allowIDEOpcodes}
	return vm.runStatic(deployedBytecode, callDataHex)
}

func (vm *evmSubsetVM) runStatic(deployedBytecode, callDataHex string) (evmStaticResult, error) {
	var codeBuffer [512]byte
	code, err := decodeEVMInput(deployedBytecode, codeBuffer[:])
	if err != nil {
		return evmStaticResult{}, fmt.Errorf("decode deployed bytecode: %w", err)
	}
	var calldataBuffer [128]byte
	callData, err := decodeEVMInput(callDataHex, calldataBuffer[:])
	if err != nil {
		return evmStaticResult{}, fmt.Errorf("decode calldata: %w", err)
	}
	if len(callData) < 4 {
		return evmStaticResult{}, errors.New("local EVM subset requires at least a 4-byte staticcall selector")
	}
	if vm.allowIDEOpcodes && len(callData) > 4 {
		vm.stack = make([]*big.Int, 0, 16)
	} else {
		vm.stack = make([]*big.Int, 0, 8)
	}
	vm.readOnly = true
	return vm.run(code, callData)
}

func runStatefulEVMSubset(deployedBytecode, callDataHex, caller string, storage map[string]string) (evmStateTransitionResult, error) {
	var codeBuffer [512]byte
	code, err := decodeEVMInput(deployedBytecode, codeBuffer[:])
	if err != nil {
		return evmStateTransitionResult{}, fmt.Errorf("decode deployed bytecode: %w", err)
	}
	var calldataBuffer [128]byte
	callData, err := decodeEVMInput(callDataHex, calldataBuffer[:])
	if err != nil {
		return evmStateTransitionResult{}, fmt.Errorf("decode calldata: %w", err)
	}
	if len(callData) < 4 {
		return evmStateTransitionResult{}, errors.New("local EVM subset requires at least a 4-byte transaction selector")
	}
	vm := evmSubsetVM{
		storage:  storage,
		stack:    make([]*big.Int, 0, 8),
		caller:   evmAddressInt(caller),
		readOnly: false,
	}
	result, err := vm.run(code, callData)
	if err != nil {
		return evmStateTransitionResult{}, err
	}
	if len(vm.storageWrites) == 0 {
		// Successful calls always return independently writable storage.
		vm.storage = copyRuntimeStorage(vm.storage)
	}
	return evmStateTransitionResult{
		EncodedResult: result.EncodedResult,
		StepCount:     result.StepCount,
		StorageWrites: vm.storageWrites,
		Logs:          vm.executionLogs,
		LogCount:      len(vm.executionLogs),
		Storage:       vm.storage,
	}, nil
}

type evmSubsetVM struct {
	storage         map[string]string
	memory          []byte
	ideMemoryEnd    int
	stack           []*big.Int
	caller          *big.Int
	contractAddress string
	chainID         int64
	blockTime       time.Time
	pc              int
	steps           int
	readOnly        bool
	allowIDEOpcodes bool // Enabled only for IDE static calls.
	storageWrites   []StorageWrite
	executionLogs   []ExecutionLog
}

const maxEVMSubsetSteps = 2048
const maxIDEMemory = 1 << 20

var uint256Mod = new(big.Int).Lsh(big.NewInt(1), 256)

// uint256Max is a read-only stack word, like ideSmallStackWords.
var uint256Max = new(big.Int).Sub(uint256Mod, big.NewInt(1))

// IDE stack words are read-only operands. Arithmetic uses a new result receiver.
var ideSmallStackWords = func() [256]big.Int {
	var words [256]big.Int
	for i := range words {
		words[i].SetUint64(uint64(i))
	}
	return words
}()

func (vm *evmSubsetVM) run(code, calldata []byte) (evmStaticResult, error) {
	var selfCodeHash *big.Int
	for vm.pc < len(code) {
		vm.steps++
		if vm.steps > maxEVMSubsetSteps {
			return evmStaticResult{}, errEVMStepLimit
		}
		op := code[vm.pc]
		vm.pc++
		switch {
		case op == 0x00: // STOP
			return evmStaticResult{EncodedResult: "0x", StepCount: vm.steps}, nil
		case op == 0x01: // ADD
			a, b, err := vm.pop2()
			if err != nil {
				return evmStaticResult{}, err
			}
			if vm.allowIDEOpcodes && a.IsUint64() && b.IsUint64() {
				sum, carry := bits.Add64(a.Uint64(), b.Uint64(), 0)
				if carry == 0 {
					vm.pushIDEUint64(sum)
					continue
				}
			}
			vm.pushArithmetic(new(big.Int).Add(a, b))
		case op == 0x02 && vm.allowIDEOpcodes: // MUL
			a, b, err := vm.pop2()
			if err != nil {
				return evmStaticResult{}, err
			}
			if a.IsUint64() && b.IsUint64() {
				high, product := bits.Mul64(a.Uint64(), b.Uint64())
				if high == 0 {
					vm.pushIDEUint64(product)
					continue
				}
			}
			vm.pushArithmetic(new(big.Int).Mul(a, b))
		case op == 0x03: // SUB
			a, b, err := vm.pop2()
			if err != nil {
				return evmStaticResult{}, err
			}
			if vm.allowIDEOpcodes && a.IsUint64() && b.IsUint64() {
				difference, borrow := bits.Sub64(a.Uint64(), b.Uint64(), 0)
				if borrow == 0 {
					vm.pushIDEUint64(difference)
					continue
				}
			}
			vm.pushArithmetic(new(big.Int).Sub(a, b))
		case (op == 0x04 || op == 0x05) && vm.allowIDEOpcodes: // DIV, SDIV
			dividend, divisor, err := vm.pop2()
			if err != nil {
				return evmStaticResult{}, err
			}
			// In a 256-bit word, uint64 operands have a clear sign bit.
			if dividend.IsUint64() && divisor.IsUint64() {
				var quotient uint64
				if denominator := divisor.Uint64(); denominator != 0 {
					quotient = dividend.Uint64() / denominator
				}
				vm.pushIDEUint64(quotient)
				continue
			}
			if op == 0x05 && vm.pushSignedDivMod64(dividend, divisor, false) {
				continue
			}
			quotient := new(big.Int)
			if divisor.Sign() != 0 {
				if op == 0x05 {
					dividend, divisor = signedEVMWord(dividend), signedEVMWord(divisor)
				}
				quotient.Quo(dividend, divisor)
			}
			vm.pushArithmetic(quotient)
		case (op == 0x06 || op == 0x07) && vm.allowIDEOpcodes: // MOD, SMOD
			dividend, divisor, err := vm.pop2()
			if err != nil {
				return evmStaticResult{}, err
			}
			if dividend.IsUint64() && divisor.IsUint64() {
				var remainder uint64
				if denominator := divisor.Uint64(); denominator != 0 {
					remainder = dividend.Uint64() % denominator
				}
				vm.pushIDEUint64(remainder)
				continue
			}
			if op == 0x07 && vm.pushSignedDivMod64(dividend, divisor, true) {
				continue
			}
			remainder := new(big.Int)
			if divisor.Sign() != 0 {
				if op == 0x07 {
					dividend, divisor = signedEVMWord(dividend), signedEVMWord(divisor)
				}
				// Rem keeps the sign of the dividend for a signed remainder.
				remainder.Rem(dividend, divisor)
			}
			vm.pushArithmetic(remainder)
		case (op == 0x08 || op == 0x09) && vm.allowIDEOpcodes: // ADDMOD, MULMOD
			a, b, err := vm.pop2()
			if err != nil {
				return evmStaticResult{}, err
			}
			modulus, err := vm.pop()
			if err != nil {
				return evmStaticResult{}, err
			}
			result := new(big.Int)
			if modulus.Sign() != 0 {
				// Reduce the full intermediate value before returning a stack word.
				if op == 0x08 {
					result.Add(a, b)
				} else {
					result.Mul(a, b)
				}
				result.Mod(result, modulus)
			}
			vm.stack = append(vm.stack, result)
		case op == 0x0a && vm.allowIDEOpcodes: // EXP
			base, exponent, err := vm.pop2()
			if err != nil {
				return evmStaticResult{}, err
			}
			// Reduce during exponentiation, including for full-width exponents.
			vm.stack = append(vm.stack, new(big.Int).Exp(base, exponent, uint256Mod))
		case op == 0x0b && vm.allowIDEOpcodes: // SIGNEXTEND
			index, value, err := vm.pop2()
			if err != nil {
				return evmStaticResult{}, err
			}
			if index.IsUint64() && index.Uint64() < 31 {
				var word [32]byte
				value.FillBytes(word[:])
				sign := len(word) - 1 - int(index.Uint64())
				padding := byte(0)
				if word[sign]&0x80 != 0 {
					padding = 0xff
				}
				for i := range word[:sign] {
					word[i] = padding
				}
				value = new(big.Int).SetBytes(word[:])
			}
			vm.stack = append(vm.stack, value)
		case op == 0x10: // LT
			a, b, err := vm.pop2()
			if err != nil {
				return evmStaticResult{}, err
			}
			vm.pushBool(a.Cmp(b) < 0)
		case op == 0x11: // GT
			a, b, err := vm.pop2()
			if err != nil {
				return evmStaticResult{}, err
			}
			vm.pushBool(a.Cmp(b) > 0)
		case op == 0x12: // SLT
			a, b, err := vm.pop2()
			if err != nil {
				return evmStaticResult{}, err
			}
			vm.pushBool(compareSignedWords(a, b) < 0)
		case op == 0x13: // SGT
			a, b, err := vm.pop2()
			if err != nil {
				return evmStaticResult{}, err
			}
			vm.pushBool(compareSignedWords(a, b) > 0)
		case op == 0x14: // EQ
			a, b, err := vm.pop2()
			if err != nil {
				return evmStaticResult{}, err
			}
			vm.pushBool(a.Cmp(b) == 0)
		case op == 0x15: // ISZERO
			value, err := vm.pop()
			if err != nil {
				return evmStaticResult{}, err
			}
			vm.pushBool(value.Sign() == 0)
		case op == 0x16: // AND
			a, b, err := vm.pop2()
			if err != nil {
				return evmStaticResult{}, err
			}
			// Either narrow operand clears all result bits above bit 63.
			if vm.allowIDEOpcodes && (a.IsUint64() || b.IsUint64()) {
				vm.pushIDEUint64(a.Uint64() & b.Uint64())
				continue
			}
			vm.stack = append(vm.stack, new(big.Int).And(a, b))
		case op == 0x17 && vm.allowIDEOpcodes: // OR
			a, b, err := vm.pop2()
			if err != nil {
				return evmStaticResult{}, err
			}
			if a.IsUint64() && b.IsUint64() {
				vm.pushIDEUint64(a.Uint64() | b.Uint64())
				continue
			}
			vm.stack = append(vm.stack, new(big.Int).Or(a, b))
		case op == 0x18 && vm.allowIDEOpcodes: // XOR
			a, b, err := vm.pop2()
			if err != nil {
				return evmStaticResult{}, err
			}
			if a.IsUint64() && b.IsUint64() {
				vm.pushIDEUint64(a.Uint64() ^ b.Uint64())
				continue
			}
			vm.stack = append(vm.stack, new(big.Int).Xor(a, b))
		case op == 0x19 && vm.allowIDEOpcodes: // NOT
			value, err := vm.pop()
			if err != nil {
				return evmStaticResult{}, err
			}
			switch {
			case value.Sign() == 0:
				vm.stack = append(vm.stack, uint256Max)
			case value.Cmp(uint256Max) == 0:
				vm.pushIDEUint64(0)
			default:
				vm.pushArithmetic(new(big.Int).Not(value))
			}
		case op == 0x1a && vm.allowIDEOpcodes: // BYTE
			index, value, err := vm.pop2()
			if err != nil {
				return evmStaticResult{}, err
			}
			var result byte
			if index.IsUint64() && index.Uint64() < 32 {
				var word [32]byte
				value.FillBytes(word[:])
				result = word[index.Uint64()]
			}
			vm.stack = append(vm.stack, &ideSmallStackWords[result])
		case op == 0x1b: // SHL
			shift, value, err := vm.pop2()
			if err != nil {
				return evmStaticResult{}, err
			}
			distance := shift.Uint64()
			if !shift.IsUint64() || distance >= 256 {
				if vm.allowIDEOpcodes {
					vm.pushIDEUint64(0)
				} else {
					vm.push(big.NewInt(0))
				}
				continue
			}
			if vm.allowIDEOpcodes {
				if distance == 0 {
					vm.stack = append(vm.stack, value)
					continue
				}
				if value.BitLen() <= 64-int(distance) {
					vm.pushIDEUint64(value.Uint64() << distance)
					continue
				}
			}
			vm.pushArithmetic(new(big.Int).Lsh(value, uint(distance)))
		case op == 0x1c: // SHR
			shift, value, err := vm.pop2()
			if err != nil {
				return evmStaticResult{}, err
			}
			distance := shift.Uint64()
			if !shift.IsUint64() || distance >= 256 {
				if vm.allowIDEOpcodes {
					vm.pushIDEUint64(0)
				} else {
					vm.push(big.NewInt(0))
				}
				continue
			}
			if vm.allowIDEOpcodes {
				if distance == 0 {
					vm.stack = append(vm.stack, value)
					continue
				}
				if value.IsUint64() {
					vm.pushIDEUint64(value.Uint64() >> distance)
					continue
				}
			}
			vm.stack = append(vm.stack, new(big.Int).Rsh(value, uint(distance)))
		case op == 0x1d && vm.allowIDEOpcodes: // SAR
			shift, value, err := vm.pop2()
			if err != nil {
				return evmStaticResult{}, err
			}
			if shift.Sign() == 0 {
				vm.stack = append(vm.stack, value)
				continue
			}
			negative := value.Bit(255) != 0
			// Shifting by 255 already fills the word with copies of its sign bit.
			if !shift.IsUint64() || shift.Uint64() >= 255 {
				if negative {
					vm.stack = append(vm.stack, uint256Max)
				} else {
					vm.pushIDEUint64(0)
				}
				continue
			}
			distance := uint(shift.Uint64())
			if !negative && value.IsUint64() {
				vm.pushIDEUint64(value.Uint64() >> distance)
				continue
			}
			if negative {
				result := new(big.Int).Set(value)
				result.Sub(result, uint256Mod)
				vm.pushArithmetic(result.Rsh(result, distance))
			} else {
				vm.stack = append(vm.stack, new(big.Int).Rsh(value, distance))
			}
		case op == 0x20: // SHA3
			offset, size, err := vm.pop2()
			if err != nil {
				return evmStaticResult{}, err
			}
			count := intFromBig(size)
			if vm.allowIDEOpcodes {
				if count == 0 && size.Sign() != 0 {
					vm.ideMemoryEnd = maxIDEMemory + 1
				} else {
					vm.noteIDEMemoryRange(offset, count)
				}
			}
			var scratch [64]byte
			input := vm.memSlice(offset, count, scratch[:])
			// The digest is already an owned, unsigned 256-bit word.
			vm.stack = append(vm.stack, new(big.Int).SetBytes(legacyKeccak256(input)))
		case op == 0x30 && vm.allowIDEOpcodes: // ADDRESS
			address, err := vm.ideContractAddress()
			if err != nil {
				return evmStaticResult{}, err
			}
			vm.stack = append(vm.stack, new(big.Int).SetBytes(address[:]))
		case op == 0x33: // CALLER
			if vm.caller == nil {
				return evmStaticResult{}, errEVMStaticCallerUnavailable
			}
			// The IDE can share a normalized caller with its immutable stack words.
			if vm.allowIDEOpcodes && vm.caller.Sign() >= 0 && vm.caller.BitLen() <= 256 {
				vm.stack = append(vm.stack, vm.caller)
			} else {
				vm.push(vm.caller)
			}
		case op == 0x34: // CALLVALUE
			if vm.allowIDEOpcodes {
				vm.stack = append(vm.stack, &ideSmallStackWords[0])
			} else {
				vm.push(big.NewInt(0))
			}
		case op == 0x35: // CALLDATALOAD
			offset, err := vm.pop()
			if err != nil {
				return evmStaticResult{}, err
			}
			vm.stack = append(vm.stack, vm.loadWord(calldata, offset))
		case op == 0x36: // CALLDATASIZE
			size := len(calldata)
			if vm.allowIDEOpcodes {
				vm.pushIDEUint64(uint64(size))
			} else {
				vm.push(big.NewInt(int64(size)))
			}
		case (op == 0x37 || op == 0x39 || op == 0x3c) && vm.allowIDEOpcodes: // CALLDATACOPY, CODECOPY, EXTCODECOPY
			var account *big.Int
			if op == 0x3c {
				var err error
				account, err = vm.pop()
				if err != nil {
					return evmStaticResult{}, err
				}
			}
			destination, source, err := vm.pop2()
			if err != nil {
				return evmStaticResult{}, err
			}
			size, err := vm.pop()
			if err != nil {
				return evmStaticResult{}, err
			}
			if size.Sign() == 0 {
				continue
			}
			if account != nil {
				if err := vm.checkIDESelfCodeTarget(account); err != nil {
					return evmStaticResult{}, err
				}
			}
			if !destination.IsUint64() || destination.Uint64() >= maxIDEMemory ||
				!size.IsUint64() || size.Uint64() > maxIDEMemory-destination.Uint64() {
				switch op {
				case 0x39:
					return evmStaticResult{}, errors.New("CODECOPY range exceeds local IDE memory limit")
				case 0x3c:
					return evmStaticResult{}, errEVMIDEExternalCodeCopyLimit
				default:
					return evmStaticResult{}, errors.New("CALLDATACOPY range exceeds local IDE memory limit")
				}
			}
			start := int(destination.Uint64())
			end := start + int(size.Uint64())
			vm.growMemory(end)
			target := vm.memory[start:end]
			data := code
			if op == 0x37 {
				data = calldata
			}
			copied := 0
			if source.IsUint64() && source.Uint64() < uint64(len(data)) {
				copied = copy(target, data[int(source.Uint64()):])
			}
			clear(target[copied:])
		case op == 0x38 && vm.allowIDEOpcodes: // CODESIZE
			vm.stack = append(vm.stack, big.NewInt(int64(len(code))))
		case (op == 0x3b || op == 0x3f) && vm.allowIDEOpcodes: // EXTCODESIZE, EXTCODEHASH
			target, err := vm.pop()
			if err != nil {
				return evmStaticResult{}, err
			}
			if err := vm.checkIDESelfCodeTarget(target); err != nil {
				return evmStaticResult{}, err
			}
			if op == 0x3b {
				vm.pushIDEUint64(uint64(len(code)))
				continue
			}
			// The code and the digest word are immutable for this execution.
			if selfCodeHash == nil {
				selfCodeHash = new(big.Int).SetBytes(legacyKeccak256(code))
			}
			vm.stack = append(vm.stack, selfCodeHash)
		case op == 0x3d && vm.allowIDEOpcodes: // RETURNDATASIZE
			// The buffer starts empty, and this interpreter has no child calls.
			vm.pushIDEUint64(0)
		case op == 0x3e && vm.allowIDEOpcodes: // RETURNDATACOPY
			_, offset, err := vm.pop2()
			if err != nil {
				return evmStaticResult{}, err
			}
			length, err := vm.pop()
			if err != nil {
				return evmStaticResult{}, err
			}
			// This interpreter has no child calls, so only [0, 0) is valid.
			if offset.Sign() != 0 || length.Sign() != 0 {
				return evmStaticResult{}, errEVMReturnDataBounds
			}
		case op == 0x42 && vm.allowIDEOpcodes: // TIMESTAMP
			seconds := vm.blockTime.Unix()
			if vm.blockTime.IsZero() || seconds < 0 {
				return evmStaticResult{}, errEVMStaticBlockTimeUnavailable
			}
			vm.pushIDEUint64(uint64(seconds))
		case op == 0x46 && vm.allowIDEOpcodes: // CHAINID
			if vm.chainID <= 0 {
				return evmStaticResult{}, errEVMStaticChainIDUnavailable
			}
			vm.stack = append(vm.stack, big.NewInt(vm.chainID))
		case op == 0x50: // POP
			if _, err := vm.pop(); err != nil {
				return evmStaticResult{}, err
			}
		case op == 0x51: // MLOAD
			offset, err := vm.pop()
			if err != nil {
				return evmStaticResult{}, err
			}
			if vm.allowIDEOpcodes {
				vm.noteIDEMemoryRange(offset, 32)
			}
			vm.stack = append(vm.stack, vm.loadWord(vm.memory, offset))
		case op == 0x52: // MSTORE
			offset, value, err := vm.pop2()
			if err != nil {
				return evmStaticResult{}, err
			}
			if vm.allowIDEOpcodes {
				vm.noteIDEMemoryRange(offset, 32)
			}
			vm.storeMemoryWord(offset, value)
		case op == 0x53 && vm.allowIDEOpcodes: // MSTORE8
			offset, value, err := vm.pop2()
			if err != nil {
				return evmStaticResult{}, err
			}
			if !offset.IsUint64() || offset.Uint64() >= maxIDEMemory {
				return evmStaticResult{}, errors.New("MSTORE8 offset exceeds local IDE memory limit")
			}
			start := int(offset.Uint64())
			vm.growMemory(start + 1)
			var word [32]byte
			value.FillBytes(word[:])
			vm.memory[start] = word[len(word)-1]
		case op == 0x54: // SLOAD
			slot, err := vm.pop()
			if err != nil {
				return evmStaticResult{}, err
			}
			if vm.allowIDEOpcodes {
				vm.stack = append(vm.stack, vm.ideStorageWord(slot))
			} else {
				vm.stack = append(vm.stack, storageValue(vm.storage, slot))
			}
		case op == 0x55: // SSTORE
			if vm.readOnly {
				return evmStaticResult{}, errors.New("SSTORE is not allowed in local staticcall subset")
			}
			slot, value, err := vm.pop2()
			if err != nil {
				return evmStaticResult{}, err
			}
			key := storageKey(slot)
			previous := storageValueAtKey(vm.storage, slot, key)
			encoded := hexWord(value)
			if len(vm.storageWrites) == 0 {
				vm.storage = copyRuntimeStorage(vm.storage)
			}
			vm.storage[key] = encoded
			vm.storageWrites = append(vm.storageWrites, StorageWrite{
				Opcode:        "SSTORE",
				Slot:          key,
				PreviousValue: hexWord(previous),
				NewValue:      encoded,
			})
		case op == 0x56: // JUMP
			dest, err := vm.pop()
			if err != nil {
				return evmStaticResult{}, err
			}
			if err := vm.jump(code, dest); err != nil {
				return evmStaticResult{}, err
			}
		case op == 0x57: // JUMPI
			dest, condition, err := vm.pop2()
			if err != nil {
				return evmStaticResult{}, err
			}
			if condition.Sign() != 0 {
				if err := vm.jump(code, dest); err != nil {
					return evmStaticResult{}, err
				}
			}
		case op == 0x59 && vm.allowIDEOpcodes: // MSIZE
			end := max(vm.ideMemoryEnd, len(vm.memory))
			if end > maxIDEMemory {
				return evmStaticResult{}, errEVMIDEActiveMemoryLimit
			}
			vm.pushIDEUint64(uint64((end + 31) &^ 31))
		case op == 0x5b: // JUMPDEST
		case op == 0x5c && vm.allowIDEOpcodes: // TLOAD
			if _, err := vm.pop(); err != nil {
				return evmStaticResult{}, err
			}
			// Each IDE read starts with empty transient storage. This
			// interpreter has neither transient writes nor child calls.
			vm.pushIDEUint64(0)
		case op == 0x5e && vm.allowIDEOpcodes: // MCOPY
			destination, source, err := vm.pop2()
			if err != nil {
				return evmStaticResult{}, err
			}
			size, err := vm.pop()
			if err != nil {
				return evmStaticResult{}, err
			}
			if size.Sign() == 0 {
				continue
			}
			if !destination.IsUint64() || !source.IsUint64() || !size.IsUint64() {
				return evmStaticResult{}, errors.New("MCOPY range exceeds local IDE memory limit")
			}
			last := max(destination.Uint64(), source.Uint64())
			if last >= maxIDEMemory || size.Uint64() > maxIDEMemory-last {
				return evmStaticResult{}, errors.New("MCOPY range exceeds local IDE memory limit")
			}
			to, from, count := int(destination.Uint64()), int(source.Uint64()), int(size.Uint64())
			vm.growMemory(int(last) + count)
			copy(vm.memory[to:to+count], vm.memory[from:from+count])
		case op == 0x5f: // PUSH0
			if vm.allowIDEOpcodes {
				vm.stack = append(vm.stack, &ideSmallStackWords[0])
			} else {
				vm.stack = append(vm.stack, new(big.Int))
			}
		case op >= 0x60 && op <= 0x7f:
			size := int(op - 0x5f)
			if vm.pc+size > len(code) {
				return evmStaticResult{}, errors.New("truncated PUSH data in deployed bytecode")
			}
			immediate := code[vm.pc : vm.pc+size]
			// Solidity commonly emits PUSH2 for small jump destinations.
			if vm.allowIDEOpcodes && (size == 1 || size == 2 && immediate[0] == 0) {
				vm.stack = append(vm.stack, &ideSmallStackWords[immediate[size-1]])
			} else {
				vm.stack = append(vm.stack, new(big.Int).SetBytes(immediate))
			}
			vm.pc += size
		case op >= 0x80 && op <= 0x8f:
			depth := int(op - 0x7f)
			if len(vm.stack) < depth {
				return evmStaticResult{}, errors.New("stack underflow on DUP")
			}
			word := vm.stack[len(vm.stack)-depth]
			if vm.allowIDEOpcodes {
				// Stack words are immutable. Arithmetic writes to a new result,
				// so both entries can refer to the same normalized word.
				vm.stack = append(vm.stack, word)
			} else {
				vm.push(word)
			}
		case op >= 0x90 && op <= 0x9f:
			depth := int(op - 0x8f)
			if len(vm.stack) < depth+1 {
				return evmStaticResult{}, errors.New("stack underflow on SWAP")
			}
			top := len(vm.stack) - 1
			other := top - depth
			vm.stack[top], vm.stack[other] = vm.stack[other], vm.stack[top]
		case op >= 0xa0 && op <= 0xa4:
			if vm.readOnly {
				return evmStaticResult{}, errors.New("LOG is not allowed in local staticcall subset")
			}
			if err := vm.recordLog(int(op - 0xa0)); err != nil {
				return evmStaticResult{}, err
			}
		case op == 0xf3: // RETURN
			offset, size, err := vm.pop2()
			if err != nil {
				return evmStaticResult{}, err
			}
			return evmStaticResult{EncodedResult: vm.encodeMemoryRange(offset, intFromBig(size)), StepCount: vm.steps}, nil
		case op == 0xfd:
			if vm.allowIDEOpcodes {
				return evmStaticResult{}, vm.ideRevertError()
			}
			return evmStaticResult{}, errEVMExecutionReverted
		case op == 0xfe && vm.allowIDEOpcodes: // INVALID
			return evmStaticResult{}, errEVMIDEInvalidOpcode
		default:
			return evmStaticResult{}, fmt.Errorf("unsupported opcode 0x%02x in local EVM subset", op)
		}
	}
	return evmStaticResult{}, errors.New("local EVM subset reached end of bytecode without RETURN")
}

func (vm *evmSubsetVM) ideContractAddress() ([20]byte, error) {
	var address [20]byte
	digits, ok := strings.CutPrefix(vm.contractAddress, "0x")
	if !ok || len(digits) != hex.EncodedLen(len(address)) {
		return address, errEVMStaticAddressUnavailable
	}
	if _, err := hex.Decode(address[:], []byte(digits)); err != nil {
		return address, errEVMStaticAddressUnavailable
	}
	return address, nil
}

func (vm *evmSubsetVM) checkIDESelfCodeTarget(target *big.Int) error {
	address, err := vm.ideContractAddress()
	if err != nil {
		return err
	}
	var word [32]byte
	target.FillBytes(word[:])
	// The address is the low 160 bits. The interpreter only has
	// deployed bytecode for the contract in this frame.
	if [20]byte(word[len(word)-len(address):]) != address {
		return errEVMIDEExternalCodeUnavailable
	}
	return nil
}

func (vm *evmSubsetVM) ideRevertError() error {
	const maxRevertData = 4 << 10
	offset, size, err := vm.pop2()
	if err != nil || !size.IsUint64() || size.Uint64() > maxRevertData {
		return errEVMExecutionReverted
	}
	if size.Sign() == 0 {
		return &IDEStaticRevertError{Data: "0x"}
	}
	if !offset.IsUint64() || offset.Uint64() >= maxIDEMemory ||
		size.Uint64() > maxIDEMemory-offset.Uint64() {
		return errEVMExecutionReverted
	}
	data := vm.memSlice(offset, int(size.Uint64()), nil)
	return &IDEStaticRevertError{Data: "0x" + hex.EncodeToString(data), reason: ideRevertReason(data)}
}

func ideRevertReason(data []byte) string {
	if len(data) == 36 && bytes.Equal(data[:4], []byte{0x4e, 0x48, 0x7b, 0x71}) &&
		bytes.Count(data[4:35], []byte{0}) == 31 { // Panic(uint256)
		switch data[35] {
		case 0x01:
			return "Panic(0x01): assertion failed"
		case 0x11:
			return "Panic(0x11): arithmetic overflow or underflow"
		case 0x12:
			return "Panic(0x12): division or modulo by zero"
		case 0x21:
			return "Panic(0x21): enum conversion out of bounds"
		case 0x32:
			return "Panic(0x32): index out of bounds"
		case 0x41:
			return "Panic(0x41): memory allocation exceeds Solidity limits"
		case 0x51:
			return "Panic(0x51): uninitialized internal function pointer"
		}
	}
	if !bytes.HasPrefix(data, []byte{0x08, 0xc3, 0x79, 0xa0}) { // Error(string)
		return ""
	}
	reason, ok := decodeABIDynamicBytes(data[4:])
	if !ok || len(reason) == 0 || !utf8.Valid(reason) {
		return ""
	}
	return strconv.Quote(string(reason))
}

func copyRuntimeStorage(storage map[string]string) map[string]string {
	if storage == nil {
		return make(map[string]string)
	}
	return maps.Clone(storage)
}

func (vm *evmSubsetVM) push(value *big.Int) {
	vm.stack = append(vm.stack, u256(value))
}

// pushArithmetic takes ownership of a new arithmetic result and wraps it to 256 bits.
func (vm *evmSubsetVM) pushArithmetic(value *big.Int) {
	if value.Sign() < 0 || value.BitLen() > 256 {
		value.Mod(value, uint256Mod)
	}
	vm.stack = append(vm.stack, value)
}

func (vm *evmSubsetVM) pushIDEUint64(value uint64) {
	if value < uint64(len(ideSmallStackWords)) {
		vm.stack = append(vm.stack, &ideSmallStackWords[value])
		return
	}
	vm.stack = append(vm.stack, new(big.Int).SetUint64(value))
}

// pushSignedDivMod64 handles operands that fit int64 exactly.
func (vm *evmSubsetVM) pushSignedDivMod64(dividend, divisor *big.Int, remainder bool) bool {
	numerator, ok := evmWordInt64(dividend)
	if !ok {
		return false
	}
	denominator, ok := evmWordInt64(divisor)
	if !ok {
		return false
	}
	if denominator == 0 {
		vm.pushIDEUint64(0)
		return true
	}
	if !remainder && numerator == -1<<63 && denominator == -1 {
		vm.pushIDEUint64(1 << 63)
		return true
	}
	var result int64
	if remainder {
		result = numerator % denominator
	} else {
		result = numerator / denominator
	}
	if result >= 0 {
		vm.pushIDEUint64(uint64(result))
		return true
	}
	var word [32]byte
	for i := range word[:24] {
		word[i] = 0xff
	}
	binary.BigEndian.PutUint64(word[24:], uint64(result))
	vm.stack = append(vm.stack, new(big.Int).SetBytes(word[:]))
	return true
}

func evmWordInt64(value *big.Int) (int64, bool) {
	if value.IsInt64() {
		return value.Int64(), true
	}
	if value.BitLen() != 256 {
		return 0, false
	}
	var word [32]byte
	value.FillBytes(word[:])
	if word[24] < 0x80 || bytes.Count(word[:24], []byte{0xff}) != 24 {
		return 0, false
	}
	return int64(binary.BigEndian.Uint64(word[24:])), true
}

func (vm *evmSubsetVM) pushBool(value bool) {
	if vm.allowIDEOpcodes {
		index := 0
		if value {
			index = 1
		}
		vm.stack = append(vm.stack, &ideSmallStackWords[index])
		return
	}
	word := new(big.Int)
	if value {
		word.SetInt64(1)
	}
	vm.stack = append(vm.stack, word)
}

func (vm *evmSubsetVM) pop() (*big.Int, error) {
	if len(vm.stack) == 0 {
		return nil, errors.New("stack underflow")
	}
	value := vm.stack[len(vm.stack)-1]
	vm.stack = vm.stack[:len(vm.stack)-1]
	return value, nil
}

func (vm *evmSubsetVM) pop2() (*big.Int, *big.Int, error) {
	a, err := vm.pop()
	if err != nil {
		return nil, nil, err
	}
	b, err := vm.pop()
	if err != nil {
		return nil, nil, err
	}
	return a, b, nil
}

func (vm *evmSubsetVM) jump(code []byte, dest *big.Int) error {
	if !dest.IsUint64() {
		return errors.New("jump destination exceeds local EVM subset bounds")
	}
	next := int(dest.Uint64())
	if next < 0 || next >= len(code) || code[next] != 0x5b {
		return fmt.Errorf("invalid jump destination %d", next)
	}
	vm.pc = next
	return nil
}

// loadWord reads a right-padded word without retaining the source bytes.
func (vm *evmSubsetVM) loadWord(data []byte, offset *big.Int) *big.Int {
	start := intFromBig(offset)
	if start >= len(data) {
		if vm.allowIDEOpcodes {
			return &ideSmallStackWords[0]
		}
		return new(big.Int)
	}
	data = data[start:]
	if len(data) >= 32 {
		word := data[:32]
		if vm.allowIDEOpcodes && [31]byte(word[:31]) == [31]byte{} {
			return &ideSmallStackWords[word[31]]
		}
		return new(big.Int).SetBytes(word)
	}
	var word [32]byte
	copy(word[:], data)
	return new(big.Int).SetBytes(word[:])
}

// noteIDEMemoryRange records logical expansion without allocating the
// zero-filled bytes that the interpreter can return directly from a read.
func (vm *evmSubsetVM) noteIDEMemoryRange(offset *big.Int, size int) {
	if size == 0 {
		return
	}
	if size > maxIDEMemory || !offset.IsUint64() || offset.Uint64() > uint64(maxIDEMemory-size) {
		vm.ideMemoryEnd = maxIDEMemory + 1
		return
	}
	vm.ideMemoryEnd = max(vm.ideMemoryEnd, int(offset.Uint64())+size)
}

// memSlice borrows memory or the caller's zeroed scratch space for this read.
func (vm *evmSubsetVM) memSlice(offset *big.Int, size int, scratch []byte) []byte {
	start := intFromBig(offset)
	if start <= len(vm.memory) && size <= len(vm.memory)-start {
		return vm.memory[start : start+size : start+size]
	}
	var out []byte
	if size <= len(scratch) {
		out = scratch[:size:size]
	} else {
		out = make([]byte, size)
	}
	if start >= len(vm.memory) {
		return out
	}
	copy(out, vm.memory[start:min(start+size, len(vm.memory))])
	return out
}

func (vm *evmSubsetVM) encodeMemoryRange(offset *big.Int, size int) string {
	if size == 0 {
		return "0x"
	}
	const smallOutputBytes = 64
	start := intFromBig(offset)
	if vm.allowIDEOpcodes && size > smallOutputBytes {
		var data []byte
		if start < len(vm.memory) {
			data = vm.memory[start : start+min(size, len(vm.memory)-start)]
		}
		return encodeLargeIDEHexReturn(data, size)
	}
	var scratch [2 + smallOutputBytes*2]byte
	length := 2 + hex.EncodedLen(size)
	var encoded []byte
	if size <= smallOutputBytes {
		encoded = scratch[:length]
	} else {
		encoded = make([]byte, length)
	}
	encoded[0], encoded[1] = '0', 'x'
	written := 2
	if start < len(vm.memory) {
		end := start + min(size, len(vm.memory)-start)
		written += hex.Encode(encoded[written:], vm.memory[start:end])
	}
	// Fill unwritten memory directly in the hex output.
	for i := written; i < len(encoded); i++ {
		encoded[i] = '0'
	}
	return string(encoded)
}

// encodeLargeIDEHexReturn encodes directly into the returned string's backing buffer.
func encodeLargeIDEHexReturn(data []byte, size int) string {
	var result strings.Builder
	result.Grow(2 + hex.EncodedLen(size))
	result.WriteString("0x")

	var chunk [512]byte
	padding := hex.EncodedLen(size - len(data))
	for len(data) != 0 {
		n := min(len(data), len(chunk)/2)
		written := hex.Encode(chunk[:], data[:n])
		result.Write(chunk[:written])
		data = data[n:]
	}
	if padding > 0 {
		zeros := chunk[:min(padding, len(chunk))]
		for i := range zeros {
			zeros[i] = '0'
		}
		for padding > 0 {
			n := min(padding, len(zeros))
			result.Write(zeros[:n])
			padding -= n
		}
	}
	return result.String()
}

func (vm *evmSubsetVM) storeMemoryWord(offset, value *big.Int) {
	start := intFromBig(offset)
	end := start + 32
	vm.growMemory(end)
	// The operand stack already holds a normalized 256-bit word.
	value.FillBytes(vm.memory[start:end])
}

func (vm *evmSubsetVM) growMemory(end int) {
	if vm.memory == nil {
		// Reserve the small working area on the first write.
		vm.memory = make([]byte, end, max(256, end))
	} else if end > len(vm.memory) {
		// Memory starts zeroed and only grows, so its unused capacity is zero.
		vm.memory = slices.Grow(vm.memory, end-len(vm.memory))[:end]
	}
}

var evmLogOpcodes = [...]string{"LOG0", "LOG1", "LOG2", "LOG3", "LOG4"}

func (vm *evmSubsetVM) recordLog(topicCount int) error {
	offset, size, err := vm.pop2()
	if err != nil {
		return err
	}
	topics := make([]string, 0, topicCount)
	for i := 0; i < topicCount; i++ {
		topic, err := vm.pop()
		if err != nil {
			return err
		}
		topics = append(topics, hexWord(topic))
	}
	data := vm.encodeMemoryRange(offset, intFromBig(size))
	vm.executionLogs = append(vm.executionLogs, ExecutionLog{
		Opcode: evmLogOpcodes[topicCount],
		Topics: topics,
		Data:   data,
	})
	return nil
}

func u256(value *big.Int) *big.Int {
	if value.Sign() >= 0 && value.BitLen() <= 256 {
		return new(big.Int).Set(value)
	}
	return new(big.Int).Mod(value, uint256Mod)
}

// compareSignedWords compares normalized stack words as signed two's complement.
func compareSignedWords(a, b *big.Int) int {
	aSign, bSign := int(a.Bit(255)), int(b.Bit(255))
	if aSign != bSign {
		return bSign - aSign
	}
	// Within each sign, the unsigned ordering is also the signed ordering.
	return a.Cmp(b)
}

// signedEVMWord reads a normalized stack word as a signed two's complement value.
func signedEVMWord(word *big.Int) *big.Int {
	if word.Bit(255) != 0 {
		return new(big.Int).Sub(word, uint256Mod)
	}
	return word
}

func intToBytes32(value *big.Int) []byte {
	out := make([]byte, 32)
	raw := u256(value).Bytes()
	copy(out[32-len(raw):], raw)
	return out
}

func storageKey(slot *big.Int) string {
	return hexWord(slot)
}

func hexWord(value *big.Int) string {
	var encoded [66]byte
	encodeHexWord(&encoded, value)
	return string(encoded[:])
}

func encodeHexWord(encoded *[66]byte, value *big.Int) {
	if value.Sign() < 0 || value.BitLen() > 256 {
		value = u256(value)
	}
	var raw [32]byte
	value.FillBytes(raw[:])
	encoded[0], encoded[1] = '0', 'x'
	hex.Encode(encoded[2:], raw[:])
}

// ideStorageWord can use the immutable IDE stack words for canonical byte values.
func (vm *evmSubsetVM) ideStorageWord(slot *big.Int) *big.Int {
	if vm.storage == nil {
		return &ideSmallStackWords[0]
	}
	var key [66]byte
	encodeHexWord(&key, slot)
	raw, ok := vm.storage[string(key[:])]
	const lastByte = 64
	if len(raw) == len(key) && strings.HasPrefix(raw, "0x") && strings.Count(raw[2:lastByte], "0") == lastByte-2 {
		var value [1]byte
		if _, err := hex.Decode(value[:], []byte(raw[lastByte:])); err == nil {
			return &ideSmallStackWords[value[0]]
		}
	}
	return decodeStorageValue(vm.storage, slot, raw, ok)
}

// storageValue returns a new word decoded from at most 32 bytes of the stored value.
func storageValue(storage map[string]string, slot *big.Int) *big.Int {
	if storage == nil {
		return big.NewInt(0)
	}
	var key [66]byte
	encodeHexWord(&key, slot)
	raw, ok := storage[string(key[:])]
	return decodeStorageValue(storage, slot, raw, ok)
}

func storageValueAtKey(storage map[string]string, slot *big.Int, key string) *big.Int {
	raw, ok := storage[key]
	return decodeStorageValue(storage, slot, raw, ok)
}

func decodeStorageValue(storage map[string]string, slot *big.Int, raw string, ok bool) *big.Int {
	if !ok {
		raw, ok = storage[slot.Text(10)]
	}
	if !ok {
		raw, ok = storage["0x"+slot.Text(16)]
	}
	if !ok {
		raw, ok = storage[fmt.Sprintf("0x%064x", slot)]
	}
	if !ok {
		return new(big.Int)
	}
	digits := strings.TrimPrefix(raw, "0x")
	var word [32]byte
	if len(digits) <= hex.EncodedLen(len(word)) {
		n, err := hex.Decode(word[:], []byte(digits))
		if err != nil {
			return new(big.Int)
		}
		return new(big.Int).SetBytes(word[:n])
	}
	// Historical overlong values are validated in full before truncation.
	decoded, err := hex.DecodeString(digits)
	if err != nil {
		return new(big.Int)
	}
	return new(big.Int).SetBytes(decoded[:len(word)])
}

func evmAddressInt(value string) *big.Int {
	value = strings.ToLower(strings.TrimSpace(value))
	var decoded [20]byte
	if len(value) == 42 && strings.HasPrefix(value, "0x") {
		if _, err := hex.Decode(decoded[:], []byte(value[2:])); err == nil {
			return new(big.Int).SetBytes(decoded[:])
		}
	}
	// Use the same fallback as the address recorded in logs.
	digits := legacyEVMAddressDigits(value)
	_, _ = hex.Decode(decoded[:], []byte(digits))
	return new(big.Int).SetBytes(decoded[:])
}

func intFromBig(value *big.Int) int {
	if value == nil || !value.IsUint64() {
		return 0
	}
	raw := value.Uint64()
	if raw > uint64(^uint(0)>>1) {
		return 0
	}
	return int(raw)
}
