/** An asynchronous input lease owns only a Send draft, never a signing operation. */
export function createRecipientInput({ getContext, parse, decode, apply, report, onStart = () => {}, accept, unavailable, bound = false }) {
  let revision = 0;
  const invalidate = () => { revision++; };
  function capture() {
    const current = ++revision, before = getContext();
    return () => {
      const after = getContext();
      return current === revision && before.open && after.open && !before.locked && !after.locked &&
        Boolean(before.account) && after.account === before.account && after.keyRevision === before.keyRevision &&
        (!bound||after.networkId===before.networkId&&after.configRevision===before.configRevision&&after.draftRevision===before.draftRevision);
    };
  }
  async function consume(load, image) {
    const live = capture();
    if (!live()) return;
    onStart();
    report("Reading recipient locally…");
    try {
      const input = await load();
      if (!live()) return;
      const result = await (image ? decode(input) : parse(input));
      if (!live()) return;
      accept(result,getContext,apply,report);
    } catch {
      if (live()) report(unavailable);
    }
  }
  function text(value) { return consume(typeof value === "function" ? value : async () => value, false); }
  function image(file) {
    return consume(async () => {
      if (!file || !["image/png", "image/jpeg", "image/webp"].includes(file.type) || file.size < 1 || file.size > 10 * 1024 * 1024) throw new Error("invalid image");
      const bytes = await file.arrayBuffer();
      if (bytes.byteLength !== file.size) throw new Error("changed image");
      return { bytes, mimeType: file.type };
    }, true);
  }
  return { invalidate, text, image };
}

export function createPaymentRecipientUI(options) {
  if((options.target??'ynx')!=='ynx')throw Error('YNX_NATIVE_ADDRESS_REQUIRED');
  return createRecipientInput({...options,bound:false,
    unavailable:"Recipient unavailable. Use a YNX Testnet address, receiving link or its QR image.",
    accept(result,_context,apply,report){
      if (!result?.ok || !/^ynx1[023456789acdefghjklmnpqrstuvwxyz]+$/u.test(result.value?.ynxAccount ?? "") ||
          result.value.chainId !== "ynx_6423-1" || result.value.asset !== "YNXT") throw new Error("invalid");
      apply(result.value.ynxAccount);
      report("Recipient filled. Enter the amount, then review the address and fee.");
    }
  });
}
