            // Test-only actions, dispatched through the real desktop update callback.
            if !home.starts_with("/tmp/") { return 11 }
            if step==4 { s.images=["$home/test image.png"] }
            let msg: Msg = match step {
                0 => .New,
                1 => .TogglePanel("models"),
                2 => .Model(s.models.find_index({ m => m.model=="deepseek-v4.1-flash" }) ?? return 36),
                3 => .Draft("Check this file."),
                4 => .Send,
                5 => .Refresh,
                6 => .TogglePanel("options"),
                7 => .Rename("Synthetic session"),
                8 => .SaveTitle,
                9 => .Pin,
                10 => .Cold,
                11 => .Task("Review the change."),
                12 => .Delegate,
                13 => .Refresh,
                14 => .Result(s.tasks.tasks[0].id.clone()),
                15 => .Close,
                16 => .ChooseTheme("nord light"),
                17 => .Fork,
                18 => .TogglePanel("inbox"),
                19 => .Peer(parent.clone()),
                20 => .Note("Peer message"),
                21 => .Post,
                22 => .Open(parent.clone()),
                23 => .TogglePanel("inbox"),
                24 => .Close,
                25 => .Tool(1),
                26 => .Tool(1),
                27 => .Search("Synthetic session"),
                28 => .Refresh,
                29 => .New,
                30 => .Open(parent.clone()),
                31 => .TogglePanel("inspect"),
                35 => .Effort("high"),
                32 => .TogglePanel("themes"),
                33 => .ChooseTheme("tokyo-night dark"),
                34 => .Close,
                _ => .Tick,
            }
            if !r.send(mut s,1,move msg,{mut state,move event,mut cmds => update(mut state,move event,mut cmds)}) { return 12 }
            if s.error!="" { std.sys.Stdio.eprintln(s.error); return 13 }
            if step==4 { parent=s.data.session.id.clone() }
            if step==1 && !s.models.any({ m => m.name!="" && m.efforts.len()>0 && m.default_effort!="" }) { return 14 }
            if step==5 || step==13 {
                if s.data.running || (step==13 && s.data.active>0) {
                    std.time.sleep(std.time.millis(20))
                    continue
                }
                if step==5 && (s.data.messages.len()<3 || s.data.messages[1].role!="tool" || s.data.messages[2].text!="Synthetic reply") { return 15 }
                if step==5 && (s.data.messages[0].time=="" || s.data.session.age=="" || s.images.len()!=0) { return 28 }
                if step==13 {
                    if s.filter!="finished" {
                        action(mut s,.Filter("finished")) catch { _ => return 37 }
                    }
                    if s.tasks.finished!=1 || s.tasks.tasks.len()!=1 || s.tasks.tasks[0].note!="Synthetic reply" || s.tasks.tasks[0].elapsed=="" { return 16 }
                }
            }
            if step==10 && (s.data.session.cold || !s.data.session.pinned || s.data.session.title!="Synthetic session") { return 17 }
            if step==14 && s.detail!="Synthetic reply" { return 19 }
            if step==17 && (s.data.session.id==parent || s.data.session.id=="") { return 20 }
            if step==23 && (s.mail.len()!=1 || s.mail[0].text!="Peer message") { return 21 }
            if step==16 && s.theme!="nord light" { return 23 }
            if step==25 && s.expanded!=2 { return 24 }
            if step==28 && !s.sessions.any({ item => item.id==parent }) { return 25 }
            if step==29 && s.data.session.id!="" { return 26 }
            if step==30 && s.data.session.id!=parent { return 27 }
            if step==31 && s.report.len()<4 { return 29 }
            if step==33 && (std.sys.Fs.read_text("$home/.byoke/appearance") ?? "")!="tokyo-night dark" { return 30 }
            if step==35 { std.sys.write_text("$home/passed","ok") ?? return 22 }
            step+=1
