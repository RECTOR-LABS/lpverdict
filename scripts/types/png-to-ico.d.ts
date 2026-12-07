// png-to-ico@3.0.2 ships no types; the generator uses its array entry route
// (exact-size PNG pair → ICO with one DIB entry per image).
declare module "png-to-ico" {
  function pngToIco(input: string | string[]): Promise<Buffer>;
  export default pngToIco;
}
