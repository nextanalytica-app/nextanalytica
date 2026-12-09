# @nextanalytica/react-native

[nextanalytica](https://nextanalytica.app) for React Native and Expo apps: screens, your own events, app versions,
JavaScript errors and failed requests to your API. It runs on the same tracker as the web tag, in plain JavaScript, so
it works in Expo Go and with the New Architecture.

Your project key (`na_…`) is in nextanalytica, under Tracking. Each app is registered in the project once per platform
(its iOS bundle id and its Android application id): your agent does it with the `add_app` tool. Batches from an app the
project doesn't know are dropped.

## Install

In an Expo app:

```sh
npx expo install @nextanalytica/react-native expo-application expo-device @react-native-async-storage/async-storage
```

In a React Native app without Expo:

```sh
npm install @nextanalytica/react-native @react-native-async-storage/async-storage
```

## Start it at the app's root

The provider starts the SDK once, before your screens render.

```tsx
import { NextanalyticsProvider } from "@nextanalytica/react-native";

export default function App() {
  return (
    <NextanalyticsProvider projectKey="na_…" apiHosts={["api.shop.example"]}>
      {/* your app */}
    </NextanalyticsProvider>
  );
}
```

Outside React, `init("na_…", options)` does the same and returns the tracker.

## Screens

With Expo Router, once in `app/_layout.tsx`: every path the app shows is a screen view.

```tsx
import { useNextanalyticsExpoRouter } from "@nextanalytica/react-native";

useNextanalyticsExpoRouter();
```

With React Navigation, pass the container's ref from `useNavigationContainerRef()` or `createNavigationContainerRef()`:
every screen is a screen view at `/<route name>`.

```tsx
import { NavigationContainer, useNavigationContainerRef } from "@react-navigation/native";
import { useNextanalyticsNavigation } from "@nextanalytica/react-native";

const ref = useNavigationContainerRef();
useNextanalyticsNavigation(ref);

<NavigationContainer ref={ref}>{/* screens */}</NavigationContainer>
```

Anything else: `screen("Checkout", "/checkout")`. The route is the screen's path (`/<name>` by default) and the name its
title.

## Events, people and consent

```ts
import { consent, identify, reset, track } from "@nextanalytica/react-native";

track("signup_completed", { plan: "team" });
consent("granted"); // at every launch, from the answer your consent screen keeps; "denied" removes what was kept
identify("user_8412", { plan: "team" }); // only after a yes
reset(); // on sign-out
```

Before a yes nothing is kept on the phone: the session lives in memory for the launch, there is no device id, and
nextanalytica counts visitors with a daily hash, as for a website. After `consent("granted")` the SDK keeps a random
device id and any batch the network didn't take in AsyncStorage (memory only without it). The SDK doesn't remember the
answer itself: call `consent` at every launch, as a website does on every page. The device id kept after an earlier yes
is used again once you do. A `consent("denied")` removes everything the SDK kept. The SDK never asks for App Tracking
Transparency: nothing is shared across apps.

## Options

| Option | What it does |
| --- | --- |
| `apiHosts` | Your API's hosts (`api.shop.example`, subdomains included). Requests to them that fail (5xx, or no answer) are reported, method and path only, at most 5 a screen. None by default. |
| `release` | Your own release label. By default the app's `version+build` (`1.4.0+57`), with `.ota-` and the update's first 8 characters after an expo-updates update (`1.4.0+57.ota-3f2a1b9c`). |
| `appId`, `version`, `build` | The app's id, version and build, when expo-application isn't installed. |
| `captureRejections` | Report unhandled promise rejections (Hermes), `true` by default. Hermes keeps one rejection tracker: with a crash reporter that takes it, pass `false`. Sentry is recognized and left alone without it. |
| `endpoint` | Where batches go; `https://t.nextanalytica.app/e` by default. |

## What it sends

- **The app:** its id, platform, version and build, the OS and its version, the device model, and whether it is a
  development build.
- **Development builds** (`__DEV__`, or a simulator or emulator per expo-device) go to your agent's `dev_report` and are
  never stored. A release build's numbers are what your agent reads with `query` and `check_release`.
- **JavaScript errors** with their stack, from React Native's global handler (your previous handler still runs), and
  unhandled promise rejections (Hermes; see `captureRejections`).
- **Failed requests** to `apiHosts` only.

Batches leave every 5 seconds, when 50 events wait and when the app goes to the background. A batch the network doesn't
take, or the server answers with an error (5xx) or not within 15 seconds, is tried again later. Nothing the SDK does throws into your app.

## Optional modules

| Module | Without it |
| --- | --- |
| `expo-application` | Pass `appId`, `version` and `build`. |
| `expo-device` | The model comes from React Native on Android only; simulators count as release builds unless `__DEV__`. |
| `@react-native-async-storage/async-storage` | Everything stays in memory for the launch. |
| `expo-updates` | No `.ota-` in the release. |
| `expo-router`, `@react-navigation/native` | Use `screen()`. |

On the web (react-native-web) the SDK does nothing: use [the tag](https://nextanalytica.app/docs/tracking/installation).
