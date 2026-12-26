
// Appended to the test build only.
int32_t bn_simulate_viewer(int32_t step);
int32_t bn_simulate(int32_t step) {
    ByokeComposer *text = composer();
    if (!text) return 0;
    if (step == 1) {
        for (NSString *part in @[@"Héllo", @"\n", @"second line", @"\n", @"third line"])
            [text insertText:part replacementRange:text.selectedRange];
        return 1;
    }
    if (step == 2) {
        // The editor must be focused, inside the window, and above the Metal view.
        NSView *root = g_scroll.superview;
        if (text.window.firstResponder != text || !NSContainsRect(root.bounds, g_scroll.frame)) return 0;
        if ([root.subviews indexOfObject:g_scroll] <= [root.subviews indexOfObject:metal_view()]) return 0;
        [text doCommandBySelector:@selector(insertNewline:)];
        return 1;
    }
    if (step == 3) return text.string.length == 0;
    return bn_simulate_viewer(step);
}
