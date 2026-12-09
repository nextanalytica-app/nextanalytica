// The part of react-native the SDK uses (a peer: not installed here; the tests run on test/stubs/react-native).
declare module "react-native" {
  export const Platform: { OS: string; Version: string | number; constants?: Record<string, unknown> };
  export const AppState: { addEventListener(type: "change", listener: (state: string) => void): { remove(): void } };
}
