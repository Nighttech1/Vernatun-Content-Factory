from email.message import Message
import io
import json
from pathlib import Path
import socket
import tempfile
import unittest
from unittest.mock import Mock, patch

from reference import PublicVideoCard, destination, observed_stats, public_url, read_public_video


class ReferenceTest(unittest.TestCase):
    def test_canonical_urls(self):
        self.assertEqual(public_url("https://youtu.be/abcdefghijk?t=7"), ("youtube", "https://www.youtube.com/watch?v=abcdefghijk"))
        self.assertEqual(public_url("https://www.instagram.com/reel/ClipId/?igsh=private"), ("instagram", "https://www.instagram.com/reel/ClipId/"))
        self.assertEqual(public_url("https://www.tiktok.com/@sample/video/123456789"), ("tiktok", "https://www.tiktok.com/@sample/video/123456789"))
        for url in ("http://youtube.com/watch?v=abcdefghijk", "https://youtube.com.example.net/watch?v=abcdefghijk",
                    "https://instagram.com@127.0.0.1/reel/abc/", "https://youtube.com/redirect?url=https://example.com",
                    "https://127.0.0.1/private", "https://www.youtube.com:8443/watch?v=abcdefghijk"):
            with self.subTest(url=url), self.assertRaises(ValueError):
                public_url(url)

    def test_only_provider_numeric_metrics_are_forwarded(self):
        self.assertEqual(observed_stats({"view_count": 42, "like_count": False, "repost_count": 9,
                                        "comment_count": -1, "title": "ignored"}, "origin", "time"),
                         [{"metric": "views", "value": 42, "source": "origin", "observedAt": "time"}])

    def test_pinned_dns_and_redirect_host_rules(self):
        def result(*addresses):
            return [(socket.AF_INET, socket.SOCK_STREAM, 6, "", (ip, 443)) for ip in addresses]
        with patch("reference.socket.getaddrinfo", return_value=result("8.8.8.8")) as lookup:
            self.assertEqual(destination("cdn1.googlevideo.com:443", "youtube"), ("8.8.8.8", 443))
            lookup.assert_called_once()
            for origin in ("googlevideo.com:80", "googlevideo.com.example.org:443", "example.org:443", "www.tiktok.com:443"):
                with self.assertRaises(ValueError):
                    destination(origin, "youtube")
            self.assertEqual(lookup.call_count, 1)
        for addr in ("169.254.169.254", "127.0.0.1", "10.1.2.3", "192.168.0.1", "224.0.0.1", "0.0.0.0"):
            with patch("reference.socket.getaddrinfo", return_value=result("8.8.8.8", addr)), self.assertRaises(ValueError):
                destination("www.youtube.com:443", "youtube")

    def test_video_object_is_bound_to_the_exact_reel_and_instagram_cdn(self):
        url = "https://scontent-abc1-2.xx.fbcdn.net/v/foo.mp4?temporary=1"
        canonical = "https://picmany.com/reel/Reel123"
        def parsed(page, media, type="VideoObject", **extra):
            parser = PublicVideoCard("Reel123")
            data = {"@type":type,"url":page,"contentUrl":media,**extra}
            parser.feed('<script type="application/ld+json">' + json.dumps(data) + '</script>')
            return parser.videos
        self.assertEqual(parsed(canonical,url),{url})
        self.assertFalse(parsed(canonical+"/other",url))
        self.assertFalse(parsed(canonical,url,"ImageObject"))
        self.assertFalse(parsed(canonical,url,requiresSubscription=True))
        for broken in ("https://scontent.cdninstagram.com.evil/vid.mp4","http://scontent.cdninstagram.com/vid.mp4",
                       "https://example.com@video.fbcdn.net/foo","https://video.fbcdn.net:1234/foo","https://127.0.0.1/foo"):
            self.assertFalse(parsed(canonical,broken))
        for broken in ("evil.picmany.com:443","any.cdninstagram.com:443","scontent.fbcdn.net:80"):
            with self.assertRaises(ValueError):
                destination(broken,"public-card")

    def test_public_cdn_rejects_wrong_type_redirect_and_excess_length(self):
        page, url = "https://picmany.com/reel/ABC", "https://scontent.cdninstagram.com/video.mp4"
        html = '<script type="application/ld+json">' + json.dumps({"@type":"VideoObject","url":page,"contentUrl":url}) + '</script>'
        class Response(io.BytesIO):
            def __init__(self, data, url, mime, length):
                super().__init__(data)
                self._url, self.status = url, 200
                self.headers = Message()
                self.headers["Content-Type"] = mime
                self.headers["Content-Length"] = str(length)
            def geturl(self):
                return self._url
        for destination_url, mime, length, data in [(url,"text/html",2,b"no"),(url,"video/mp4",335544321,b"no"),
                                                    (url+"/other","video/mp4",2,b"no"),(url,"video/mp4",3,b"no")]:
            http = Mock()
            http.open.side_effect = [Response(html.encode(),page,"text/html",len(html)), Response(data,destination_url,mime,length)]
            with tempfile.TemporaryDirectory() as temp, self.assertRaises(ValueError):
                read_public_video(http,"ABC",Path(temp)/"incoming")

class RuTest(unittest.TestCase):
    def test_ru(self):
        url='https://rutube.ru/video/'+'a'*32+'/'
        self.assertEqual(public_url(url+'?private=1'),('rutube',url))
        with self.assertRaises(ValueError):
            public_url(url.replace('.ru/','.ru.example.com/'))
