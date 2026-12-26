            // Test-only: type through AppKit in a real window and follow the text into a session.
            if !home.starts_with("/tmp/") { return 11 }
            turns+=1
            if turns>1500 { std.sys.Stdio.eprintln("stuck at step $step, draft=${s.draft} editor=${s.editor} error=${s.error}"); return 40 }
            if step==0 && s.hosted {
                nativeclient.simulate(1)
                step=1
            } else if step==1 && s.draft=="Héllo\nsecond line\nthird line" && s.editor>50.0 {
                if !nativeclient.simulate(2) { return 41 }
                step=2
            } else if step==2 && s.data.session.id!="" && s.draft=="" && !s.data.running && s.data.messages.len()>=2 {
                if s.data.messages[0].text!="Héllo\nsecond line\nthird line" { return 42 }
                // The cleared draft must reach the view, and the editor must shrink again.
                if s.editor<40.0 && nativeclient.simulate(3) { step=3 }
            } else if step==3 && !s.follow && !s.landing && s.diagrams.len()==2 {
                // The valid source has an image and the invalid one keeps its text.
                let images: u64=0
                for key in s.diagrams.keys() {
                    if s.diagrams.lookup(key) is .Some(d) {
                        if !d.image.is_none() && d.width>60.0 && d.height>30.0 { images+=1 }
                    }
                }
                if images!=1 { return 43 }
                turns=0
                step=4
            } else if step==4 && turns>30 {
                let _=r.with_window(1) {mut window => let _=window.screenshot("$home/window.png") }
                action(mut s,.Diagram("flowchart TD\n  A[Start] --> B{Ready?}\n  B -->|yes| C[Ship]\n  B -->|no| A")) catch { _ => return 44 }
                step=5
            } else if step==5 && nativeclient.simulate(4) {
                step=6
            } else if step==6 && nativeclient.simulate(5) {
                std.sys.write_text("$home/passed","ok") ?? return 45
                return 0
            }
            r.wake_now()
            std.time.sleep(std.time.millis(10))
