using System;
using System.Buffers.Binary;

namespace YNXDeveloper;

// Windows CRT startup descriptor layout used by the bundled Node/libuv build.
// Only 0..2 (NUL), 9 (project), 10 (task) and 11 (local HTTP) are populated.
internal static class WindowsInheritedDescriptors
{
    internal static byte[] Build(IntPtr[] handles, int pointerSize)
    {
        if (handles.Length != 6 || pointerSize is not (4 or 8)) throw new ArgumentException("Invalid inherited descriptor table.");
        const int count = 12; var result = new byte[4 + count + count * pointerSize]; BinaryPrimitives.WriteInt32LittleEndian(result, count);
        result.AsSpan(4 + count).Fill(0xff);
        for (var index = 0; index < handles.Length; index++)
        {
            var slot = index < 3 ? index : index + 6; var raw = handles[index].ToInt64();
            if (raw == 0 || raw == -1 || raw == -2 || (pointerSize == 4 && (ulong)raw > uint.MaxValue)) throw new ArgumentException("Invalid inherited handle.");
            result[4 + slot] = (byte)(index < 3 ? 0x41 : 0x09);
            var destination = result.AsSpan(4 + count + slot * pointerSize, pointerSize);
            if (pointerSize == 8) BinaryPrimitives.WriteInt64LittleEndian(destination, raw); else BinaryPrimitives.WriteUInt32LittleEndian(destination, (uint)raw);
        }
        return result;
    }
}
