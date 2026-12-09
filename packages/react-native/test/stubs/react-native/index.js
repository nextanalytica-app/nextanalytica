// The hand-written mock of react-native: Platform and AppState read what the test put in globalThis.__na.
const na = () => globalThis.__na;
export const Platform = {
  get OS() { return na().os; },
  get Version() { return na().version; },
  get constants() { return na().platformConstants; },
};
export const AppState = {
  addEventListener(type, fn) {
    const all = na().appState;
    all.add(fn);
    return { remove: () => all.delete(fn) };
  },
};
