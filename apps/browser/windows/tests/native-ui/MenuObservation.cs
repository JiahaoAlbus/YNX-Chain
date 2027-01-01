#if YNX_DESKTOP_OBSERVATION
using System;

namespace YNXBrowser.NativeUi;

// An opt-in witness, never a fallback for the unattended installation run.
// Neither the focused peer nor a foreground change establishes a human action.
internal enum Foreground { Unknown, Other, Browser }
internal enum Seen { Waiting, Other, Covered, LocalFocusPending, Home, Button, Popup }
internal enum Phase { Home, Button, Popup, Return, Observed, LostForeground, WrongOrder, WrongReturn }

internal sealed class MenuObservation
{
    public Phase Phase { get; private set; } = Phase.Home;
    public Foreground First { get; private set; }
    public bool ForegroundSeen { get; private set; }
    public bool HomeSeen { get; private set; }
    public string Operator { get; private set; } = "NotConfirmed";
    public bool Confirmed => Phase == Phase.Observed && Operator is "SelectedBrowserAndUsedKeys" or "UsedKeysOnly";
    Seen last;
    public bool Complete => Phase is Phase.Observed or Phase.LostForeground or Phase.WrongOrder or Phase.WrongReturn;

    public void WindowShown(Foreground value)
    {
        if (sampled) return;
        sampled = true;
        First = value;
    }
    bool sampled;

    public void Observe(Seen value)
    {
        if (Complete || value == Seen.Waiting) return;
        HomeSeen = true;
        if (value == Seen.Other)
        {
            if (ForegroundSeen) Phase = Phase.LostForeground;
            return;
        }
        ForegroundSeen = true;
        last = value;
        if (value is Seen.Covered or Seen.LocalFocusPending) return;
        Phase = (Phase, value) switch
        {
            (Phase.Home, Seen.Home) => Phase.Button,
            (Phase.Button, Seen.Button) => Phase.Popup,
            (Phase.Popup, Seen.Popup) => Phase.Return,
            (Phase.Return, Seen.Button) => Phase.Observed,
            (Phase.Home, Seen.Popup) or (Phase.Button, Seen.Popup) or (Phase.Popup, Seen.Home) => Phase.WrongOrder,
            // A later shortcut must not disguise focus returning to another control.
            (Phase.Return, Seen.Home) => Phase.WrongReturn,
            _ => Phase
        };
    }

    public void Confirm(string? answer)
    {
        if (!ForegroundSeen || Operator != "NotConfirmed") return;
        Operator = (Phase == Phase.Observed, answer) switch
        {
            (true, "1") => "SelectedBrowserAndUsedKeys",
            (true, "2") => "UsedKeysOnly",
            (false, "1") => "SelectedBrowserIncomplete",
            (false, "2") => "NoSelectionIncomplete",
            _ => "NotConfirmed"
        };
    }

    public string Outcome => Phase switch
    {
        Phase.LostForeground => "ForegroundInterrupted",
        Phase.WrongOrder => "ButtonTransitionNotObserved",
        Phase.WrongReturn => "ReturnFocusNotObserved",
        Phase.Observed => "MenuAndReturnObserved",
        _ when !HomeSeen => "LocalHomeNotObserved",
        _ when last == Seen.Covered => "ButtonObscured",
        _ when last == Seen.LocalFocusPending => "LocalFocusUnavailable",
        Phase.Home when !ForegroundSeen => "ReadyForegroundNotObserved",
        Phase.Home => "InitialHomeNotObserved",
        Phase.Button => "ButtonFocusNotObserved",
        Phase.Popup => "MenuNotObserved",
        _ => "ReturnFocusNotObserved"
    };

    // Deterministic contract only. No application, screen, archive or proof is involved.
    internal static int CheckOrder()
    {
        int cases = 0;
        void Check(string reason, string? answer, bool confirmed, params Seen[] samples)
        {
            var trace = new MenuObservation();
            trace.WindowShown(Foreground.Other);
            trace.WindowShown(Foreground.Browser);
            foreach (var sample in samples) trace.Observe(sample);
            trace.Confirm(answer);
            if (trace.Outcome != reason || trace.Confirmed != confirmed || trace.First != Foreground.Other ||
                (trace.Operator == "SelectedBrowserAndUsedKeys") != (confirmed && answer == "1"))
                throw new InvalidOperationException("Order case " + cases);
            cases++;
        }
        Check("LocalHomeNotObserved", "1", false, Seen.Waiting);
        Check("ReadyForegroundNotObserved", "1", false, Seen.Other, Seen.Other);
        Check("LocalFocusUnavailable", "1", false, Seen.LocalFocusPending);
        Check("ButtonObscured", "1", false, Seen.Covered);
        Check("ButtonFocusNotObserved", "1", false, Seen.Home);
        Check("MenuNotObserved", "1", false, Seen.Home, Seen.Button, Seen.Button);
        Check("ReturnFocusNotObserved", "1", false, Seen.Home, Seen.Button, Seen.Popup, Seen.Home);
        Check("ForegroundInterrupted", "1", false, Seen.Home, Seen.Other, Seen.Button, Seen.Popup, Seen.Button);
        Check("ForegroundInterrupted", "2", false, Seen.Home, Seen.Button, Seen.Popup, Seen.Other, Seen.Button);
        Check("ReturnFocusNotObserved", "1", false, Seen.Home, Seen.Button, Seen.Popup, Seen.Home, Seen.Button);
        Check("ButtonTransitionNotObserved", "1", false, Seen.Home, Seen.Popup, Seen.Button);
        Check("ButtonTransitionNotObserved", "1", false, Seen.Home, Seen.Button, Seen.Home, Seen.Popup, Seen.Button);
        Check("MenuAndReturnObserved", null, false, Seen.Home, Seen.Button, Seen.Popup, Seen.Button);
        Check("MenuAndReturnObserved", "x", false, Seen.Home, Seen.Button, Seen.Popup, Seen.Button);
        Check("MenuAndReturnObserved", "1", true, Seen.Other, Seen.Home, Seen.Button, Seen.Waiting,
            Seen.Popup, Seen.Popup, Seen.Button);
        Check("MenuAndReturnObserved", "2", true, Seen.Home, Seen.Button, Seen.Popup, Seen.Button);
        Console.WriteLine("Decision cases only = " + cases);
        return 0;
    }
}
#endif
