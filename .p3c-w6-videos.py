import concurrent.futures
import json
import re
import sys
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path

HEADERS = {'User-Agent': 'Mozilla/5.0', 'Accept-Language': 'en-US,en;q=0.9'}

def fetch(url):
    with urllib.request.urlopen(urllib.request.Request(url, headers=HEADERS), timeout=25) as response:
        return response.read().decode('utf-8')

def search(query):
    page = fetch('https://www.youtube.com/results?hl=en&gl=US&search_query=' + urllib.parse.quote(query))
    match = re.search(r'var ytInitialData = (.*?);</script>', page)
    if not match:
        return {'query': query, 'error': 'No search data'}
    result = []
    def walk(value):
        if isinstance(value, dict):
            if 'videoRenderer' in value:
                video = value['videoRenderer']
                flat = lambda field: ''.join(row.get('text', '') for row in video.get(field, {}).get('runs', [])) or video.get(field, {}).get('simpleText', '')
                result.append({'id': video['videoId'], 'title': flat('title'), 'channel': flat('ownerText'), 'duration': flat('lengthText')})
            if 'lockupViewModel' in value:
                video = value['lockupViewModel']
                if video.get('contentType') == 'LOCKUP_CONTENT_TYPE_VIDEO':
                    metadata = video.get('metadata', {}).get('lockupMetadataViewModel', {})
                    result.append({'id': video.get('contentId'), 'title': metadata.get('title', {}).get('content')})
            for child in value.values():
                walk(child)
        elif isinstance(value, list):
            for child in value:
                walk(child)
    walk(json.loads(match[1]))
    return {'query': query, 'videos': result[:9]}

def verify(video_id):
    embed = json.loads(fetch('https://www.youtube.com/oembed?url=https://www.youtube.com/watch?v=' + video_id + '&format=json'))
    page = fetch('https://www.youtube.com/watch?hl=en&gl=US&v=' + video_id)
    match = re.search(r'var ytInitialPlayerResponse = (.*?);(?:var |</script>)', page)
    data = json.loads(match[1]) if match else {}
    details = data.get('videoDetails', {})
    try:
        skip = json.loads(fetch('https://sponsor.ajay.app/api/skipSegments?videoID=' + video_id + '&categories=%5B%22sponsor%22%2C%22selfpromo%22%5D'))
    except urllib.error.HTTPError as error:
        skip = [] if error.code == 404 else {'error': str(error)}
    return {'id': video_id, 'title': embed['title'], 'channel': embed['author_name'], 'seconds': details.get('lengthSeconds'), 'embed': details.get('isCrawlable') is not False and '"playableInEmbed":true' in page, 'description': details.get('shortDescription'), 'skipSegments': skip, 'captions': data.get('captions', {}).get('playerCaptionsTracklistRenderer', {}).get('audioTracks', [])}

def safe(value):
    try:
        return (verify if sys.argv[1] == 'verify' else search)(value)
    except Exception as error:
        return {'input': value, 'error': str(error)}

rows = list(concurrent.futures.ThreadPoolExecutor(max_workers=4).map(safe, sys.argv[2:]))
Path('.p3c-w6-video-' + sys.argv[1] + '-latest.json').write_text(json.dumps(rows, indent=2), encoding='utf-8')
for row in rows:
    print(json.dumps(row))
