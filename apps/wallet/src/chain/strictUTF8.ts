/** Strict incremental UTF-8 without TextDecoder streaming/fatal options, which
 * the WalletConnect React Native encoding shim does not implement. */
export class StrictUTF8Decoder {
  private characters=0;
  private remaining=0;
  private codePoint=0;
  private minimum=0;
  private first=true;
  private readonly parts:string[]=[];
  private readonly units:number[]=[];
  constructor(private readonly maxCharacters:number,private readonly invalid:()=>never,private readonly tooLarge:()=>never,private readonly preserveInitialBOM=false){}
  append(bytes:Uint8Array):void {
    for(const byte of bytes){
      if(this.remaining){
        if((byte&0xc0)!==0x80)this.invalid();
        this.codePoint=(this.codePoint<<6)|(byte&0x3f);
        if(--this.remaining===0){
          if(this.codePoint<this.minimum||this.codePoint>0x10ffff||this.codePoint>=0xd800&&this.codePoint<=0xdfff)this.invalid();
          this.appendCodePoint(this.codePoint);
        }
      }else if(byte<=0x7f)this.appendCodePoint(byte);
      else if(byte>=0xc2&&byte<=0xdf){this.remaining=1;this.codePoint=byte&0x1f;this.minimum=0x80}
      else if(byte>=0xe0&&byte<=0xef){this.remaining=2;this.codePoint=byte&0x0f;this.minimum=0x800}
      else if(byte>=0xf0&&byte<=0xf4){this.remaining=3;this.codePoint=byte&0x07;this.minimum=0x10000}
      else this.invalid();
    }
  }
  finish():string {
    if(this.remaining)this.invalid();
    if(this.units.length){this.parts.push(String.fromCharCode(...this.units));this.units.length=0}
    return this.parts.join("");
  }
  private appendCodePoint(point:number):void {
    // HTTP text drops an initial BOM; exact message review can retain it.
    if(this.first){this.first=false;if(point===0xfeff&&!this.preserveInitialBOM)return}
    this.characters+=point>0xffff?2:1;
    if(this.characters>this.maxCharacters)this.tooLarge();
    if(point>0xffff){point-=0x10000;this.units.push(0xd800+(point>>10),0xdc00+(point&1023))}else this.units.push(point);
    if(this.units.length>=4096){this.parts.push(String.fromCharCode(...this.units));this.units.length=0}
  }
}
