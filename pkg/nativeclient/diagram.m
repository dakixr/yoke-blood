#import <AppKit/AppKit.h>
#import <WebKit/WebKit.h>

// Mermaid needs a browser engine. Diagram source is untrusted, so it runs in a view with no
// network, storage or navigation. The view can load only the files listed below, which the
// daemon embeds, and they arrive over its Unix socket.

int bn_open(const char *path, size_t len, int port, const char *data, size_t n);
int64_t bn_read(int fd, char *buf, size_t len);
int bn_wait(int fd, int commands, int ms);
void bn_close(int fd);
void bn_wake_diagram(void);
NSView *bn_metal_view(void);

static NSString *const kScheme = @"byoke-diagram";
static NSString *const kPage =
    @"<!doctype html><meta charset=utf-8><meta http-equiv=Content-Security-Policy content=\"default-src 'none';"
     "script-src byoke-diagram: 'unsafe-inline';style-src byoke-diagram: 'unsafe-inline';img-src blob: data:;base-uri 'none';form-action 'none'\">"
     "<link rel=stylesheet href=/assets/css/base.css><link rel=stylesheet href=/assets/css/cooperation.css>"
     "<link rel=stylesheet href=/assets/css/themes.css><link rel=stylesheet href=/assets/css/mermaid.css>"
     "<style>html,body{margin:0;height:100%;overflow:hidden}</style>"
     "<script src=/assets/vendor/mermaid.min.js></script><script src=/assets/vendor/mermaid-renderer.js></script>"
     "<script type=module>import{createDiagramViewer}from'/assets/js/session/mermaid-viewer.js';window.createDiagramViewer=createDiagramViewer;window.ready=true</script><body>";

// Shared by the snapshot and the viewer.
static NSString *const kRender =
    @"while(!window.ready)await new Promise(r=>setTimeout(r,20));"
     "document.documentElement.dataset.theme=mode;document.documentElement.dataset.colorTheme=color;"
     "const result=await renderDiagram(source,mode);if(!result)return null;"
     "const image=new Image();image.alt=result.title||'Diagram';image.draggable=false;"
     "const url=URL.createObjectURL(new Blob([result.svg],{type:'image/svg+xml'}));image.src=url;"
     "try{await image.decode()}finally{URL.revokeObjectURL(url)}";

static NSData *asset(NSString *home, NSString *path) {
    const char *socket = [home stringByAppendingPathComponent:@".byoke/daemon.sock"].fileSystemRepresentation;
    NSData *head = [[NSString stringWithFormat:@"GET %@ HTTP/1.0\r\nHost: localhost\r\nConnection: close\r\n\r\n", path]
        dataUsingEncoding:NSUTF8StringEncoding];
    int fd = bn_open(socket, strlen(socket), 0, head.bytes, head.length);
    if (fd < 0) return nil;
    NSMutableData *all = [NSMutableData data];
    NSMutableData *chunk = [NSMutableData dataWithLength:262144];
    int64_t n = 0;
    while (all.length < 16777216 && bn_wait(fd, -1, 3000) > 0 && (n = bn_read(fd, chunk.mutableBytes, chunk.length)) > 0)
        [all appendBytes:chunk.bytes length:(NSUInteger)n];
    bn_close(fd);
    NSRange end = [all rangeOfData:[NSData dataWithBytes:"\r\n\r\n" length:4] options:0 range:NSMakeRange(0, all.length)];
    if (n != 0 || end.location == NSNotFound || all.length < 12 || memcmp((const char *)all.bytes + 8, " 200", 4)) return nil;
    return [all subdataWithRange:NSMakeRange(NSMaxRange(end), all.length - NSMaxRange(end))];
}

@interface ByokeDiagramHost : NSObject <WKURLSchemeHandler, WKNavigationDelegate, WKScriptMessageHandler>
// Work for pages that have not loaded. Loaded pages map to NSNull.
@property(strong) NSMapTable<WKWebView *, id> *waiting;
@end

@implementation ByokeDiagramHost
- (void)webView:(WKWebView *)view didFinishNavigation:(WKNavigation *)navigation {
    (void)navigation;
    void (^work)(void) = [self.waiting objectForKey:view];
    [self.waiting setObject:(id)NSNull.null forKey:view];
    if (work) work();
}

- (void)view:(WKWebView *)view whenLoaded:(void (^)(void))work {
    if ([self.waiting objectForKey:view] == (id)NSNull.null) work();
    else [self.waiting setObject:[work copy] forKey:view];
}

- (void)webView:(WKWebView *)view startURLSchemeTask:(id<WKURLSchemeTask>)task {
    (void)view;
    static NSDictionary<NSString *, NSString *> *allowed;
    static NSMutableDictionary<NSString *, NSData *> *cache;
    if (!allowed) {
        cache = [NSMutableDictionary dictionary];
        allowed = @{
            @"/" : @"text/html",
            @"/assets/css/base.css" : @"text/css", @"/assets/css/cooperation.css" : @"text/css",
            @"/assets/css/themes.css" : @"text/css", @"/assets/css/mermaid.css" : @"text/css",
            @"/assets/vendor/mermaid.min.js" : @"text/javascript",
            @"/assets/vendor/mermaid-renderer.js" : @"text/javascript",
            @"/assets/js/session/mermaid-viewer.js" : @"text/javascript",
        };
    }
    NSURL *url = task.request.URL;
    NSString *type = allowed[url.path];
    NSData *body = [url.path isEqual:@"/"] ? [kPage dataUsingEncoding:NSUTF8StringEncoding] : cache[url.path];
    if (type && !body) {
        body = asset(NSProcessInfo.processInfo.environment[@"HOME"] ?: NSHomeDirectory(), url.path);
        if (body) cache[url.path] = body;
    }
    if (!type || !body) {
        [task didFailWithError:[NSError errorWithDomain:NSURLErrorDomain code:NSURLErrorFileDoesNotExist userInfo:nil]];
        return;
    }
    NSDictionary *headers = @{@"Content-Type" : [type stringByAppendingString:@"; charset=utf-8"], @"Access-Control-Allow-Origin" : @"*"};
    [task didReceiveResponse:[[NSHTTPURLResponse alloc] initWithURL:url statusCode:200 HTTPVersion:@"HTTP/1.1" headerFields:headers]];
    [task didReceiveData:body];
    [task didFinish];
}
- (void)webView:(WKWebView *)view stopURLSchemeTask:(id<WKURLSchemeTask>)task { (void)view; (void)task; }

- (void)webView:(WKWebView *)view decidePolicyForNavigationAction:(WKNavigationAction *)action
                                                  decisionHandler:(void (^)(WKNavigationActionPolicy))decide {
    (void)view;
    NSURL *url = action.request.URL;
    decide([url.scheme isEqual:kScheme] && [url.path isEqual:@"/"] ? WKNavigationActionPolicyAllow : WKNavigationActionPolicyCancel);
}

- (void)userContentController:(WKUserContentController *)controller didReceiveScriptMessage:(WKScriptMessage *)message {
    (void)controller; (void)message;
    extern void bn_diagram_close(void);
    bn_diagram_close();
}
@end

static ByokeDiagramHost *g_host;
static WKWebView *g_renderer, *g_viewer;
static bool g_busy;
static uint64_t g_generation;
static NSData *g_pixels;
static int32_t g_width, g_height, g_points, g_state;  // 0 idle, 1 drawn, 2 invalid

static WKWebView *page(NSRect frame) {
    if (!g_host) {
        g_host = [[ByokeDiagramHost alloc] init];
        g_host.waiting = [NSMapTable weakToStrongObjectsMapTable];
    }
    WKWebViewConfiguration *config = [[WKWebViewConfiguration alloc] init];
    config.websiteDataStore = WKWebsiteDataStore.nonPersistentDataStore;
    config.preferences.javaScriptCanOpenWindowsAutomatically = NO;
    [config setURLSchemeHandler:g_host forURLScheme:kScheme];
    [config.userContentController addScriptMessageHandler:g_host name:@"closed"];
    WKWebView *view = [[WKWebView alloc] initWithFrame:frame configuration:config];
    view.navigationDelegate = g_host;
    [view loadRequest:[NSURLRequest requestWithURL:[NSURL URLWithString:[kScheme stringByAppendingString:@"://app/"]]]];
    return view;
}

static void finish(uint64_t generation, NSData *pixels, int32_t width, int32_t height) {
    if (generation != g_generation) return;
    g_pixels = pixels;
    g_width = width;
    g_height = height;
    g_state = pixels ? 1 : 2;
    g_busy = false;
    bn_wake_diagram();
}

static NSData *rgba(NSImage *image, int32_t *width, int32_t *height) {
    CGImageRef source = [image CGImageForProposedRect:NULL context:nil hints:nil];
    size_t w = source ? CGImageGetWidth(source) : 0, h = source ? CGImageGetHeight(source) : 0;
    if (!w || !h || w > 8192 || h > 8192) return nil;
    NSMutableData *data = [NSMutableData dataWithLength:w * h * 4];
    CGColorSpaceRef space = CGColorSpaceCreateWithName(kCGColorSpaceSRGB);
    CGContextRef context = CGBitmapContextCreate(data.mutableBytes, w, h, 8, w * 4, space, (CGBitmapInfo)kCGImageAlphaPremultipliedLast);
    CGColorSpaceRelease(space);
    if (!context) return nil;
    CGContextDrawImage(context, CGRectMake(0, 0, w, h), source);
    CGContextRelease(context);
    *width = (int32_t)w;
    *height = (int32_t)h;
    return data;
}

// Start drawing one diagram. Returns 0 while another is in progress or without a window.
int32_t bn_diagram_draw(const uint8_t *source, size_t length, const uint8_t *theme, size_t theme_length) {
    @autoreleasepool {
        NSView *metal = bn_metal_view();
        if (!metal || g_busy || g_state) return 0;
        NSString *text = [[NSString alloc] initWithBytes:source length:length encoding:NSUTF8StringEncoding];
        NSArray<NSString *> *look = [[[NSString alloc] initWithBytes:theme length:theme_length encoding:NSUTF8StringEncoding]
            componentsSeparatedByString:@" "];
        if (!text || look.count != 2) return 0;
        if (!g_renderer) {
            g_renderer = page(NSMakeRect(0, 0, 400, 300));
            // Under the Metal view: in the window, so WebKit paints it, but never seen.
            [metal.superview addSubview:g_renderer positioned:NSWindowBelow relativeTo:metal];
        }
        g_busy = true;
        uint64_t generation = ++g_generation;
        // A script that never settles must not block later diagrams.
        dispatch_after(dispatch_time(DISPATCH_TIME_NOW, 12 * NSEC_PER_SEC), dispatch_get_main_queue(), ^{
            if (generation != g_generation || !g_busy) return;
            [g_renderer removeFromSuperview];
            g_renderer = nil;
            finish(generation, nil, 0, 0);
        });
        NSString *script = [kRender stringByAppendingString:
            @"const scale=Math.min(1,2000/image.naturalWidth,2000/image.naturalHeight);"
             "const w=Math.ceil(image.naturalWidth*scale),h=Math.ceil(image.naturalHeight*scale);"
             "image.style.cssText=`display:block;width:${w}px;height:${h}px`;"
             "document.body.style.background='var(--panel)';document.body.replaceChildren(image);return[w,h];"];
        WKWebView *renderer = g_renderer;
        [g_host view:renderer whenLoaded:^{ [renderer callAsyncJavaScript:script arguments:@{@"source" : text, @"color" : look[0], @"mode" : look[1]}
                                inFrame:nil inContentWorld:WKContentWorld.pageWorld
                      completionHandler:^(id size, NSError *error) {
            if (generation != g_generation) return;
            if (error) NSLog(@"byoke diagram: %@", error);
            if (error || ![size isKindOfClass:NSArray.class] || [size count] != 2) { finish(generation, nil, 0, 0); return; }
            NSSize area = NSMakeSize([size[0] doubleValue], [size[1] doubleValue]);
            g_points = (int32_t)area.width;
            [renderer setFrameSize:area];
            WKSnapshotConfiguration *shot = [[WKSnapshotConfiguration alloc] init];
            shot.rect = (NSRect){NSZeroPoint, area};
            [renderer takeSnapshotWithConfiguration:shot completionHandler:^(NSImage *image, NSError *failure) {
                int32_t w = 0, h = 0;
                NSData *pixels = failure ? nil : rgba(image, &w, &h);
                finish(generation, pixels, w, h);
            }];
        }]; }];
        return 1;
    }
}

// 0 means none is ready, 1 is a drawing of width * height * 4 bytes, and 2 is invalid source.
int32_t bn_diagram_state(void) { return g_state; }
int32_t bn_diagram_width(void) { return g_width; }
int32_t bn_diagram_height(void) { return g_height; }
// Width in points. The pixel size also includes the screen's scale.
int32_t bn_diagram_points(void) { return g_points; }

// Copy the finished drawing, or discard it when the buffer does not match.
int32_t bn_diagram_take(uint8_t *output, size_t capacity) {
    int32_t ok = g_state == 1 && capacity == g_pixels.length;
    if (ok) [g_pixels getBytes:output length:capacity];
    g_pixels = nil;
    g_state = 0;
    return ok;
}

// Cover the window with the web client's zoom and pan viewer.
int32_t bn_diagram_open(const uint8_t *source, size_t length, const uint8_t *theme, size_t theme_length) {
    @autoreleasepool {
        extern void bn_diagram_close(void);
        NSView *metal = bn_metal_view();
        NSString *text = [[NSString alloc] initWithBytes:source length:length encoding:NSUTF8StringEncoding];
        NSArray<NSString *> *look = [[[NSString alloc] initWithBytes:theme length:theme_length encoding:NSUTF8StringEncoding]
            componentsSeparatedByString:@" "];
        if (!metal || !text || look.count != 2) return 0;
        bn_diagram_close();
        WKWebView *view = page(metal.frame);
        g_viewer = view;
        view.autoresizingMask = NSViewWidthSizable | NSViewHeightSizable;
        [metal.superview addSubview:view positioned:NSWindowAbove relativeTo:nil];
        [metal.window makeFirstResponder:view];
        NSString *script = [kRender stringByAppendingString:
            @"const viewer=createDiagramViewer(image);document.body.replaceChildren(viewer.card);"
             "const dialog=viewer.card.querySelector('dialog');"
             "viewer.card.querySelector('[data-action=expand]').click();"
             "dialog.addEventListener('close',()=>webkit.messageHandlers.closed.postMessage(0));return true;"];
        [g_host view:view whenLoaded:^{ [view callAsyncJavaScript:script arguments:@{@"source" : text, @"color" : look[0], @"mode" : look[1]}
                          inFrame:nil inContentWorld:WKContentWorld.pageWorld
                completionHandler:^(id result, NSError *error) {
            if (view == g_viewer && (error || ![result isEqual:@YES])) bn_diagram_close();
        }]; }];
        return 1;
    }
}

void bn_diagram_close(void) {
    if (!g_viewer) return;
    [g_viewer.configuration.userContentController removeAllScriptMessageHandlers];
    [g_viewer removeFromSuperview];
    g_viewer = nil;
    NSView *metal = bn_metal_view();
    [metal.window makeFirstResponder:metal];
}
