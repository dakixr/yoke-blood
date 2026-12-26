"""Render reproducible Metal screenshots with in-memory sample conversations."""

from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
import os
import subprocess
import sys
import tempfile

from run import build

SCENE = """
        s.error=""
        s.sessions=[]
        let titles: Vec<str>=["Polish the release notes","Check the image pipeline","Fix focus after sending","Review the cache policy","Update the quickstart"]
        let projects: Vec<str>=["byoke","studio","byoke","byoke","docs"]
        let ages: Vec<str>=["now","8m","26m","2h","3h"]
        for i in 0..titles.len() {
            s.sessions.push(nativeclient.Session {id:"session$i",title:titles[i].clone(),directory:"/Projects/${projects[i]}",age:ages[i].clone(),
                provider:"codex",model:if i==1 || i==4 { "gpt-6.1-sol" } else { "gpt-6.3-astra" },effort:"high",used:35800,limit:360000,pinned:i==0})
        }
        s.data.session=s.sessions[0].clone()
        s.models=[nativeclient.Model {provider:"codex",name:"GPT-6.3 Astra",model:"gpt-6.3-astra",efforts:["low","medium","high","xhigh"]}]
        s.data.messages=[
            nativeclient.Message {role:"user",time:"9:41 AM",text:"What changed in this release?"},
            nativeclient.Message {role:"tool",text:"read · CHANGELOG.md"},
            nativeclient.Message {role:"assistant",time:"9:41 AM",text:"byoke now keeps track of delegated work across restarts. You can also see which messages went to the model and how much each session used."},
            nativeclient.Message {role:"user",time:"9:42 AM",text:"Write a short version for the release notes."},
            nativeclient.Message {role:"assistant",time:"9:42 AM",text:"## byoke 0.7\\n\\n- **Interrupted work** waits for you to review it before the queue resumes.\\n- `Inspect` shows the last model request and its cached input.\\n- See [estimated costs](https://example.com) for a session and all its delegates.\\n\\n| Theme | Modes |\\n|---|---|\\n| Nord | Dark, light |\\n| Dracula | Dark, light |\\n\\n```sh\\nopen ~/Applications/byoke.app\\n```"},
        ]
        if (std.sys.Env.var("PANEL") ?? "")=="new" { s.data=nativeclient.Snapshot {}; s.folder="/Projects/byoke" }
        if (std.sys.Env.var("PANEL") ?? "")=="themes" { s.panel="themes" }
        s.sessions[1].state="running"
        s.sessions[2].state="waiting_input"
        s.branches.insert("/Projects/studio","image-cache")
        if (std.sys.Env.var("PANEL") ?? "")=="delegates" {
            s.panel="tasks"
            s.filter="all"
            s.data.active=2
            s.reading="c"
            s.detail="The cache key includes the **tool list**, so adding a tool starts a new cache."
            s.tasks=nativeclient.TaskPage {active:2,finished:2,tasks:[
                nativeclient.Task {id:"a",title:"Check the image pipeline",status:"running",role:"review",model:"codex · gpt-6.3-astra · high",note:"Running tests",elapsed:"2m 14s"},
                nativeclient.Task {id:"b",title:"Update the quickstart",status:"running",role:"implementation",model:"codex · gpt-6.1-sol · medium",note:"Waiting for permission",elapsed:"41s",blocked:true},
                nativeclient.Task {id:"c",title:"Review the cache policy",status:"completed",role:"research",model:"codex · gpt-6.3-astra · high",note:"The cache key includes the tool list, so adding a tool starts a new cache.",elapsed:"5m 3s"},
                nativeclient.Task {id:"d",title:"Benchmark session loading",status:"failed",role:"test",model:"opencode-go · deepseek-v4.1-flash",note:"The benchmark binary was not found.",elapsed:"12s"},
            ]}
        }
        if (std.sys.Env.var("PANEL") ?? "")=="popup" { s.peek="session1"; s.hovered="session1"; s.peek_y=177.0 }
"""


def render(output):
    output.mkdir(exist_ok=True, parents=True)
    with tempfile.TemporaryDirectory(dir="/tmp") as work:
        tmp = Path(work)
        trial = build(tmp, SCENE)
        scenes = {
            "dark": "byoke dark",
            "light": "byoke light",
            "nord": "nord dark",
            "tokyo-night": "tokyo-night dark",
            "catppuccin-light": "catppuccin light",
            "popup": "byoke dark",
            "themes": "byoke dark",
            "delegates": "byoke dark",
            "new": "byoke dark",
        }
        def scene(item):
            name, appearance = item
            home = tmp / name
            (home / ".byoke").mkdir(parents=True)
            (home / ".byoke/appearance").write_text(appearance)
            subprocess.run(
                [trial, "--headless-render", output / f"{name}.png", "--frames", "4"],
                env=dict(os.environ, HOME=str(home), PANEL=name),
                check=True,
                timeout=30,
            )

        with ThreadPoolExecutor(4) as pool:
            list(pool.map(scene, scenes.items()))


if __name__ == "__main__":
    render(Path(sys.argv[1]).resolve())
