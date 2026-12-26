
// Appended to the test build only.
int32_t bn_simulate_viewer(int32_t step) {
    static int state;
    if (step == 5) return g_viewer == nil;
    if (!g_viewer || state == 1) return state == 2;
    if (state == 2) return 1;
    state = 1;
    // Zoom through the page's own button, photograph the result, then close as a user would.
    [g_viewer callAsyncJavaScript:
        @"const b=document.querySelector('dialog[open] [data-action=plus]');if(!b)return'';b.click();"
         "return document.querySelector('.mermaid-viewer__zoom').textContent+' '+document.querySelector('img').naturalWidth"
        arguments:nil inFrame:nil inContentWorld:WKContentWorld.pageWorld completionHandler:^(id value, NSError *error) {
        if (error || ![value hasPrefix:@"125% "] || [[value substringFromIndex:5] intValue] < 60) { state = 0; return; }
        [g_viewer takeSnapshotWithConfiguration:nil completionHandler:^(NSImage *image, NSError *failure) {
            (void)failure;
            NSData *png = [[NSBitmapImageRep imageRepWithData:image.TIFFRepresentation]
                representationUsingType:NSBitmapImageFileTypePNG properties:@{}];
            [png writeToFile:[NSProcessInfo.processInfo.environment[@"HOME"] stringByAppendingPathComponent:@"viewer.png"] atomically:YES];
            [g_viewer evaluateJavaScript:@"document.querySelector('[data-action=expand]').click()" completionHandler:nil];
            state = 2;
        }];
    }];
    return 0;
}
