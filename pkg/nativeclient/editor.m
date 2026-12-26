#import <AppKit/AppKit.h>
#import <CoreText/CoreText.h>
#include <fcntl.h>
#include <unistd.h>

// A real text view hosted above Blood's Metal view. AppKit owns selection, undo,
// input methods and wrapping. Blood owns the draft and the surrounding layout.
// Every function runs on the main thread.

enum { EDITED = 1, SUBMIT = 2, ESCAPE = 3, NEW = 4, PALETTE = 5, REFRESH = 6, DRAWN = 7 };

static NSScrollView *g_scroll;
static NSMutableArray<NSNumber *> *g_events;
static int g_pipe[2] = {-1, -1};

static void post(int event) {
    if (!g_events) g_events = [NSMutableArray array];
    // One pending edit is enough, because the reader takes the whole text.
    if (event != EDITED || ![g_events.lastObject isEqual:@(EDITED)]) [g_events addObject:@(event)];
    if (g_pipe[1] >= 0) (void)!write(g_pipe[1], "x", 1);
}

@interface ByokeComposer : NSTextView <NSTextViewDelegate>
@end

@implementation ByokeComposer
- (void)textDidChange:(NSNotification *)note { (void)note; post(EDITED); }

- (BOOL)textView:(NSTextView *)view doCommandBySelector:(SEL)command {
    (void)view;
    if (command == @selector(insertNewline:)) {
        if (NSApp.currentEvent.modifierFlags & NSEventModifierFlagShift) return NO;
        post(SUBMIT);
        return YES;
    }
    if (command == @selector(cancelOperation:)) { post(ESCAPE); return YES; }
    return NO;
}

- (BOOL)performKeyEquivalent:(NSEvent *)event {
    NSEventModifierFlags mods = event.modifierFlags & NSEventModifierFlagDeviceIndependentFlagsMask;
    if (self.window.firstResponder == self && (mods & ~NSEventModifierFlagCapsLock) == NSEventModifierFlagCommand) {
        NSString *key = event.charactersIgnoringModifiers.lowercaseString;
        int code = [key isEqual:@"n"] ? NEW : [key isEqual:@"k"] ? PALETTE : [key isEqual:@"r"] ? REFRESH
            : [key isEqual:@"\r"] ? SUBMIT : 0;
        if (code) { post(code); return YES; }
    }
    return [super performKeyEquivalent:event];
}
@end

static ByokeComposer *composer(void) { return (ByokeComposer *)g_scroll.documentView; }

static NSColor *color(uint32_t rgb) {
    return [NSColor colorWithSRGBRed:((rgb >> 16) & 255) / 255.0 green:((rgb >> 8) & 255) / 255.0
                                blue:(rgb & 255) / 255.0 alpha:1];
}

static NSView *metal_view(void) {
    for (NSWindow *window in NSApp.windows)
        for (NSView *view in window.contentView.subviews)
            if ([view isKindOfClass:NSClassFromString(@"UiMetalView")]) return view;
    return nil;
}

NSView *bn_metal_view(void) { return metal_view(); }
void bn_wake_diagram(void) { post(DRAWN); }

static bool attach(void) {
    NSView *metal = metal_view();
    if (!metal) return false;
    if (g_scroll.window == metal.window) return true;
    if (g_pipe[0] < 0) {
        if (pipe(g_pipe)) return false;
        for (int i = 0; i < 2; i++) {
            fcntl(g_pipe[i], F_SETFL, O_NONBLOCK);
            fcntl(g_pipe[i], F_SETFD, FD_CLOEXEC);
        }
    }
    g_scroll = [[NSScrollView alloc] initWithFrame:NSMakeRect(0, 0, 400, 30)];
    g_scroll.drawsBackground = NO;
    g_scroll.hasVerticalScroller = YES;
    g_scroll.autohidesScrollers = YES;
    ByokeComposer *text = [[ByokeComposer alloc] initWithFrame:g_scroll.bounds];
    text.delegate = text;
    text.richText = NO;
    text.allowsUndo = YES;
    text.drawsBackground = NO;
    text.automaticQuoteSubstitutionEnabled = NO;
    text.automaticDashSubstitutionEnabled = NO;
    text.automaticTextReplacementEnabled = NO;
    text.automaticSpellingCorrectionEnabled = NO;
    text.font = [NSFont systemFontOfSize:13.5];
    text.textContainerInset = NSMakeSize(0, 5);
    text.verticallyResizable = YES;
    text.horizontallyResizable = NO;
    text.autoresizingMask = NSViewWidthSizable;
    text.textContainer.widthTracksTextView = YES;
    text.accessibilityLabel = @"Message";
    g_scroll.documentView = text;
    // Stay below Blood's overlay view so popups cover the editor.
    [metal.superview addSubview:g_scroll positioned:NSWindowAbove relativeTo:metal];
    return true;
}

// Place the editor and return its content height, or -1 without a window.
// Geometry is in points from the window's top left.
int64_t bn_composer(double x, double y, double width, double height, uint32_t ink, uint32_t caret,
                    const uint8_t *draft, size_t length) {
    if (![NSThread isMainThread] || !NSApp) return -1;
    @autoreleasepool {
        if (!attach()) return -1;
        g_scroll.hidden = width <= 0;
        ByokeComposer *text = composer();
        if (width <= 0) {
            if (text.window.firstResponder == text) [text.window makeFirstResponder:metal_view()];
            return 0;
        }
        NSView *root = g_scroll.superview;
        NSRect frame = NSMakeRect(x, root.isFlipped ? y : root.bounds.size.height - y - height, width, height);
        if (!NSEqualRects(frame, g_scroll.frame)) g_scroll.frame = frame;
        if (![text.textColor isEqual:color(ink)]) text.textColor = color(ink);
        text.insertionPointColor = color(caret);
        // Unread edits are newer than the caller's draft.
        if (![g_events containsObject:@(EDITED)]) {
            NSString *next = [[NSString alloc] initWithBytes:draft length:length encoding:NSUTF8StringEncoding];
            if (next && ![next isEqualToString:text.string]) {
                text.string = next;
                text.selectedRange = NSMakeRange(next.length, 0);
                [text.undoManager removeAllActions];
            }
        }
        [text.layoutManager ensureLayoutForTextContainer:text.textContainer];
        return (int64_t)ceil([text.layoutManager usedRectForTextContainer:text.textContainer].size.height + 10);
    }
}

int32_t bn_composer_fd(void) { return g_pipe[0]; }

int32_t bn_composer_event(void) {
    char drain[64];
    if (g_pipe[0] >= 0) while (read(g_pipe[0], drain, sizeof drain) > 0) {}
    if (g_events.count == 0) return 0;
    int event = g_events.firstObject.intValue;
    [g_events removeObjectAtIndex:0];
    return event;
}

// Copies the text, or returns -1 when it does not fit.
int64_t bn_composer_text(uint8_t *output, size_t capacity) {
    @autoreleasepool {
        NSData *data = [composer().string dataUsingEncoding:NSUTF8StringEncoding];
        if (data.length > capacity) return -1;
        [data getBytes:output length:data.length];
        return (int64_t)data.length;
    }
}

void bn_composer_focus(void) {
    if (g_scroll && !g_scroll.hidden) [g_scroll.window makeFirstResponder:composer()];
}

// Advance width in thousandths of an em for one printable ASCII character,
// using the Core Text fonts Blood draws with.
int64_t bn_advance(int32_t face, int32_t character) {
    static CTFontRef fonts[3];
    if (face < 0 || face > 2 || character < 32 || character > 126) return 0;
    if (!fonts[face]) {
        static const CTFontUIFontType types[] = {kCTFontUIFontSystem, kCTFontUIFontEmphasizedSystem, kCTFontUIFontUserFixedPitch};
        fonts[face] = CTFontCreateUIFontForLanguage(types[face], 100, NULL);
    }
    UniChar c = (UniChar)character;
    CGGlyph glyph;
    if (!fonts[face] || !CTFontGetGlyphsForCharacters(fonts[face], &c, &glyph, 1)) return 600;
    return llround(CTFontGetAdvancesForGlyphs(fonts[face], kCTFontOrientationHorizontal, &glyph, NULL, 1) * 10);
}
