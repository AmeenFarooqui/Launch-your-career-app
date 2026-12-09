jest.mock("../lib/supabase", () => ({
  ensureAnonymousSession: jest.fn().mockResolvedValue({ user: { id: "test-user" } }),
  signOutAndStartFresh: jest.fn().mockResolvedValue({ user: { id: "fresh-user" } }),
  isAnonymousUser: jest.fn().mockResolvedValue(true),
}));

import { renderRouter, screen } from "expo-router/testing-library";
import { act, fireEvent } from "@testing-library/react-native";
import { Alert } from "react-native";
import { signOutAndStartFresh, isAnonymousUser } from "../lib/supabase";

test("app boots by redirecting to the Start Page", async () => {
  renderRouter("./app", { initialUrl: "/" });

  expect(screen).toHavePathname("/start");
  expect(screen.getByText(/LAUNCH/)).toBeTruthy();
});

test("tapping the Rank tab navigates to the Leaderboard screen", async () => {
  renderRouter("./app", { initialUrl: "/(tabs)/home" });

  expect(screen.getByText(/Good (Morning|Afternoon|Evening)/)).toBeTruthy();

  fireEvent.press(screen.getByText("Rank"));

  expect(screen).toHavePathname("/leaderboard");
  expect(screen.getByText("Leaderboard")).toBeTruthy();
});

test("Start Mission navigates from Home to the Challenge screen", async () => {
  renderRouter("./app", { initialUrl: "/(tabs)/home" });

  fireEvent.press(screen.getByText("Start Mission"));

  expect(screen).toHavePathname("/challenge");
  expect(screen.getByText("Challenge #08")).toBeTruthy();
});

test("tapping the correct answer navigates to the Correct result screen", async () => {
  jest.useFakeTimers();
  renderRouter("./app", { initialUrl: "/challenge" });

  fireEvent.press(screen.getByText(/and correct/));
  act(() => {
    jest.advanceTimersByTime(400); // flush the selection-highlight pause
  });

  expect(screen).toHavePathname("/result");
  expect(screen.getByText("You got it!")).toBeTruthy();
  jest.useRealTimers();
});

test("tapping a wrong answer navigates to the Incorrect result screen", async () => {
  jest.useFakeTimers();
  renderRouter("./app", { initialUrl: "/challenge" });

  fireEvent.press(screen.getByText(/but longer/));
  act(() => {
    jest.advanceTimersByTime(400);
  });

  expect(screen).toHavePathname("/result");
  expect(screen.getByText("Not quite!")).toBeTruthy();
  jest.useRealTimers();
});

test("the Login screen's login button navigates into the app", async () => {
  renderRouter("./app", { initialUrl: "/(auth)/login" });

  fireEvent.changeText(
    screen.getByPlaceholderText("rainey@example.com"),
    "alex@example.com"
  );
  fireEvent.changeText(screen.getByPlaceholderText("••••••••"), "hunter22");
  fireEvent.press(screen.getByText("Login"));

  expect(screen).toHavePathname("/home");
});

test("logging in with empty fields shows an error and stays on Login", async () => {
  renderRouter("./app", { initialUrl: "/(auth)/login" });

  fireEvent.press(screen.getByText("Login"));

  expect(screen).toHavePathname("/login");
  expect(screen.getByText("Enter a valid email address.")).toBeTruthy();
});

test("Sign Up validates fields before entering the app", async () => {
  renderRouter("./app", { initialUrl: "/(auth)/signup" });

  fireEvent.press(screen.getByText("Create Account"));
  expect(screen).toHavePathname("/signup");
  expect(screen.getByText("Enter your full name.")).toBeTruthy();

  fireEvent.changeText(
    screen.getByPlaceholderText("Alexandrina Bartholomew"),
    "Alex B."
  );
  fireEvent.changeText(
    screen.getByPlaceholderText("Prospect High School"),
    "Prospect High"
  );
  fireEvent.changeText(
    screen.getByPlaceholderText("you@example.com"),
    "alex@example.com"
  );
  fireEvent.changeText(screen.getByPlaceholderText("••••••••"), "hunter2222");
  fireEvent.press(screen.getByText("Create Account"));

  expect(screen).toHavePathname("/home");
});

test("the Login screen's signup link navigates to Sign Up", async () => {
  renderRouter("./app", { initialUrl: "/(auth)/login" });

  fireEvent.press(screen.getByText("make one here"));

  expect(screen).toHavePathname("/signup");
});

test("Profile's Settings button navigates to the Settings screen", async () => {
  renderRouter("./app", { initialUrl: "/(tabs)/profile" });

  fireEvent.press(screen.getByText("Settings"));

  expect(screen).toHavePathname("/settings");
});

// Log Out on an anonymous account is irreversible (no email or password to come back with), so the
// student must confirm first.
async function pressLogOut(alertSpy) {
  await act(async () => {
    fireEvent.press(screen.getByText("Log Out"));
  });
  return alertSpy.mock.calls.at(-1)?.[2];
}
const confirmButton = (buttons) => buttons.find((b) => b.text === "Log out");

describe("Settings Log Out", () => {
  let alertSpy;
  let warn;
  beforeEach(() => {
    signOutAndStartFresh.mockClear();
    signOutAndStartFresh.mockResolvedValue({ user: { id: "fresh-user" } });
    isAnonymousUser.mockResolvedValue(true);
    alertSpy = jest.spyOn(Alert, "alert").mockImplementation(() => {});
    warn = jest.spyOn(console, "warn").mockImplementation(() => {});
  });
  afterEach(() => {
    alertSpy.mockRestore();
    warn.mockRestore();
  });

  test("an anonymous student must confirm, and nothing happens until they do", async () => {
    renderRouter("./app", { initialUrl: "/settings" });

    const buttons = await pressLogOut(alertSpy);

    expect(alertSpy.mock.calls.at(-1)[0]).toBe("Log out?");
    expect(alertSpy.mock.calls.at(-1)[1]).toMatch(/can.t get back|cannot get back/i);
    expect(signOutAndStartFresh).not.toHaveBeenCalled();
    expect(screen).toHavePathname("/settings");

    await act(async () => {
      await confirmButton(buttons).onPress();
    });
    expect(signOutAndStartFresh).toHaveBeenCalledTimes(1);
    expect(screen).toHavePathname("/start");
  });

  test("cancelling the confirmation keeps the student signed in, and Log Out still works afterwards", async () => {
    renderRouter("./app", { initialUrl: "/settings" });

    const first = await pressLogOut(alertSpy);
    await act(async () => {
      first.find((b) => b.style === "cancel").onPress();
    });
    expect(signOutAndStartFresh).not.toHaveBeenCalled();
    expect(screen).toHavePathname("/settings");

    const second = await pressLogOut(alertSpy); // the button is not stuck after a cancel
    await act(async () => {
      await confirmButton(second).onPress();
    });
    expect(signOutAndStartFresh).toHaveBeenCalledTimes(1);
  });

  test("a real (non-anonymous) account logs out straight away, with no warning about losing it", async () => {
    isAnonymousUser.mockResolvedValue(false);
    renderRouter("./app", { initialUrl: "/settings" });

    await act(async () => {
      fireEvent.press(screen.getByText("Log Out"));
    });

    expect(alertSpy).not.toHaveBeenCalled();
    expect(signOutAndStartFresh).toHaveBeenCalledTimes(1);
    expect(screen).toHavePathname("/start");
  });

  test("if it cannot tell whether the account is anonymous, it warns (the safe default)", async () => {
    isAnonymousUser.mockRejectedValue(new Error("storage unavailable"));
    renderRouter("./app", { initialUrl: "/settings" });

    await pressLogOut(alertSpy);

    expect(alertSpy.mock.calls.at(-1)[0]).toBe("Log out?");
  });

  test("a failed sign-out tells the user and does NOT leave the Settings screen", async () => {
    signOutAndStartFresh.mockRejectedValueOnce(new Error("storage unavailable"));
    renderRouter("./app", { initialUrl: "/settings" });

    const buttons = await pressLogOut(alertSpy);
    await act(async () => {
      await confirmButton(buttons).onPress();
    });

    expect(alertSpy).toHaveBeenLastCalledWith("Couldn't log out", expect.any(String));
    expect(screen).toHavePathname("/settings"); // still signed in, so the user must not think they are out
  });

  test("tapping Log Out twice shows only one confirmation", async () => {
    renderRouter("./app", { initialUrl: "/settings" });

    await act(async () => {
      fireEvent.press(screen.getByText("Log Out"));
      fireEvent.press(screen.getByText("Log Out"));
    });

    expect(alertSpy.mock.calls.filter((c) => c[0] === "Log out?")).toHaveLength(1);
  });
});
test("Settings does not offer Delete Account until deletion really works", async () => {
  renderRouter("./app", { initialUrl: "/settings" });

  expect(screen.queryByText("Delete Account")).toBeNull();
});

test("View Full Leaderboard expands the rankings", async () => {
  renderRouter("./app", { initialUrl: "/(tabs)/leaderboard" });

  expect(screen.queryByText("Casey M.")).toBeNull();

  fireEvent.press(screen.getByText("View Full Leaderboard"));

  expect(screen.getByText("Casey M.")).toBeTruthy();
  expect(screen.getByText("Show Top Ranks Only")).toBeTruthy();
});

test("leaderboard filters switch the board data", async () => {
  renderRouter("./app", { initialUrl: "/(tabs)/leaderboard" });

  expect(screen.getByText("Priya N.")).toBeTruthy();

  fireEvent.press(screen.getByText("My School"));

  expect(screen.queryByText("Priya N.")).toBeNull();
  expect(screen.getByText("Elle S.")).toBeTruthy();
});

test("redeeming an affordable store item deducts diamonds", async () => {
  const alertSpy = jest.spyOn(Alert, "alert");
  renderRouter("./app", { initialUrl: "/(tabs)/store" });

  fireEvent.press(screen.getByText("600")); // Coffee Card

  const buttons = alertSpy.mock.calls[0][2];
  act(() => buttons.find((b) => b.text === "Redeem").onPress());

  expect(screen.getByText("260")).toBeTruthy(); // 860 - 600
  alertSpy.mockRestore();
});
