"""The web pages the fake model's server also offers, by path: (status, headers, body)."""

import gzip
from urllib.parse import parse_qs, urlsplit

ARTICLE = """<!DOCTYPE html><html><head><title> Test  page </title><style>p {color: red}</style>
<script>if (a < b) { document.write("<p>no</p>") }</script></head>
<body><nav><ul><li><a href="/home">Home</a></li><li><a href='docs/a b?x=1&amp;y=2#top' title="The &quot;docs&quot;">Docs</a><ul><li>Nested <b>bold</b> </li></ul></li></ul></nav>
<h1>Main <em>title</em></h1><p>First para with  <strong> spaced </strong>text,<br>a break &amp; an &eacute;ntity &#8212; and `code_name*`.
<p>Second para, never closed <i>it<!-- hidden -->alic</i>
<div>Text in a div<div>Inner div</div>tail</div>
<pre><code>def f(x):
    return x * 2   # _keep_
</code></pre>
<p>Inline <code>a_b `tick`</code> and <kbd>Ctrl</kbd> <del>old</del> <u>under</u> x<sup>2</sup></p>
<blockquote><p>Quoted</p><p>Twice</p></blockquote>
<ol start="3"><li>Three</li><li><p>Four</p><p>More</p></li></ol>
<table><thead><tr><th>A</th><th>B</th></tr></thead><tbody><tr><td>1</td><td>two
lines</td></tr><tr><td colspan="2">wide</td></tr></tbody></table>
<table><tr><td>no</td><td>head</td></tr></table>
<img src="/i/pic one.png" alt="A
pic" title="T"><img src="data:image/png;base64,AAAA" data-src="lazy.png"><img alt="x" src="data:image/png;base64,AAAA">
<a href="javascript:void(0)">js</a> <a href="https://e.com/x_y">https://e.com/x_y</a> <a href="mailto:a@b.c">mail</a> <a name="n">anchor</a>
<dl><dt>Term</dt><dd>Meaning</dd></dl><hr>
<input type="checkbox" checked> done <input type="checkbox"> open <input type="text">
<h2><a href="#s">Linked heading</a></h2><h3>Three <br>lines</h3>
<video src="v.mp4" poster="p.png">clip</video><q>said</q> 1 < 2 &copy; &nbsp;end
</body></html>"""

LONG = "<html><body>" + "".join(f"<p>Paragraph {i}</p>" for i in range(2000)) + "</body></html>"

RESULTS = """<html><body>
<div class="result"><h2><a class="result__a" href="//duckduckgo.com/l/?uddg=https%3A%2F%2Fexample.org%2Fblog%3Fid%3D1&amp;rut=x">A <b>blog</b> &amp; more</a></h2>
<a class="result__snippet" href="#">Some   blog <b>text</b> here</a></div>
<div class="result"><a class="result__a" href="https://docs.example.com/guide">Guide, "official"</a><div class="result__snippet">The guide</div></div>
<div class="result"><a class="result__a" href="https://docs.example.com/guide">Again</a></div>
<div class="result"><a class="result__a" href="https://duckduckgo.com/y.js?ad=1">Ad</a></div>
<div class="result"><a class="result__a" href="https://github.com/x/missing">Repo</a></div>
</body></html>"""

FEED = """<?xml version="1.0"?><rss version="2.0"><channel><title>Bing</title>
<item><title>Tom &amp;amp; Jerry</title><link>https://example.org/tom?a=1&amp;b=2</link><description>Cat &lt;b&gt;and&lt;/b&gt; mouse</description></item>
<item><title><![CDATA[Raw <title>]]></title><link>https://arxiv.org/abs/1</link></item></channel></rss>"""

HTML = {"Content-Type": "text/html; charset=utf-8"}
PAGES = {
    "/article": (200, HTML, ARTICLE.encode()),
    "/long": (200, HTML, LONG.encode()),
    "/zipped": (200, {**HTML, "Content-Encoding": "gzip"}, gzip.compress(b"<h1>Zipped</h1>text")),
    "/data.json": (200, {"Content-Type": "application/json"}, b'{"b":[1,2.5,{"c":"\\u00e9"}],"a":{},"n":null,"e":[]}'),
    "/plain": (200, {"Content-Type": "text/plain; charset=iso-8859-1"}, b"caf\xe9 *star*\n"),
    "/feed": (200, {"Content-Type": "application/rss+xml"}, b"<rss><channel><title>Feed</title><item><title>One</title></item></channel></rss>"),
    "/moved": (302, {"Location": "/hop"}, b""),
    "/hop": (301, {"Location": "article?from=hop"}, b""),
    "/loop": (302, {"Location": "/loop"}, b""),
    "/elsewhere": (302, {"Location": "ftp://127.0.0.1/file"}, b""),
    "/missing": (404, HTML, b"<h1>gone</h1>"),
    "/broken": (500, HTML, b"oops"),
    "/empty": (200, HTML, b""),
    "docs.example.com/guide": (200, HTML, b"<title>Guide</title><body><h1>Guide</h1><p>" + b"Use the guide. " * 60 + b"</p></body>"),
    "example.org/blog": (200, HTML, b"<body><p>A blog post.</p></body>"),
    "html.duckduckgo.com/html/": (200, HTML, RESULTS.encode()),
}
# How a search goes, by the first word of the query.
SEARCHES = {
    "blocked": (202, HTML, b"<div class='anomaly-modal'></div>"),
    "nothing": (200, HTML, b"<html></html>"),
    "down": (503, HTML, b""),
}
FEEDS = {
    "blocked": (200, {"Content-Type": "text/xml"}, FEED.encode()),
    "nothing": (500, HTML, b""),
}


def page(host: str, address: str) -> tuple[int, dict[str, str], bytes]:
    url = urlsplit(address)
    word = parse_qs(url.query).get("q", [""])[0].split(" ")[0]
    if host == "html.duckduckgo.com" and word in SEARCHES:
        return SEARCHES[word]
    if host == "www.bing.com":
        return FEEDS.get(word, (404, {}, b""))
    return PAGES.get(host + url.path) or PAGES.get(url.path) or (404, HTML, b"")
