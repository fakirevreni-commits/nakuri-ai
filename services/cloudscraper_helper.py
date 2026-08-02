import cloudscraper, json, sys, urllib.parse

scraper = cloudscraper.create_scraper(
    browser={'browser': 'chrome', 'platform': 'windows', 'desktop': True, 'mobile': False},
    delay=5
)

def fetch(url):
    try:
        resp = scraper.get(url, timeout=20, headers={
            'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
            'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
            'Accept-Language': 'tr-TR,tr;q=0.9,en;q=0.8',
        })
        return resp.text
    except Exception as e:
        return json.dumps({'error': str(e)})

def fetch_json(url):
    try:
        resp = scraper.get(url, timeout=20, headers={
            'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36',
            'X-Requested-With': 'XMLHttpRequest',
        })
        return resp.text
    except Exception as e:
        return json.dumps({'error': str(e)})

if __name__ == '__main__':
    if len(sys.argv) < 2:
        print(json.dumps({'error': 'URL gerekli'}))
        sys.exit(1)

    cmd = sys.argv[1]
    url = sys.argv[2]

    if cmd == 'fetch':
        print(fetch(url))
    elif cmd == 'fetch_json':
        print(fetch_json(url))
    elif cmd == 'find_video':
        main_url = url
        html = fetch(main_url)
        
        import re
        
        # find iframe
        iframe_match = re.search(r'<iframe[^>]*src=["\']([^"\']+)["\']', html, re.I)
        if iframe_match:
            iframe_url = iframe_match.group(1)
            if iframe_url.startswith('//'):
                iframe_url = 'https:' + iframe_url
            elif iframe_url.startswith('/'):
                parsed = urllib.parse.urlparse(main_url)
                iframe_url = f'{parsed.scheme}://{parsed.netloc}{iframe_url}'
            
            print(f'IFRAME:{iframe_url}', file=sys.stderr)
            
            iframe_html = fetch(iframe_url)
            
            # find openPlayer call
            player_match = re.search(r"openPlayer\s*\(\s*'([^']+)'", iframe_html)
            if player_match:
                playlist = player_match.group(1)
                parsed_iframe = urllib.parse.urlparse(iframe_url)
                source_url = f'{parsed_iframe.scheme}://{parsed_iframe.netloc}/source2.php?v={urllib.parse.quote(playlist)}'
                
                print(f'SOURCE:{source_url}', file=sys.stderr)
                source_json = fetch_json(source_url)
                
                try:
                    data = json.loads(source_json)
                    if data.get('state') and data.get('playlist'):
                        urls = []
                        for item in data['playlist']:
                            if item.get('sources') and len(item['sources']) > 0:
                                file_url = item['sources'][0]['file']
                                m3u8_url = file_url.replace('m.php', 'master.m3u8')
                                urls.append(m3u8_url)
                        print(json.dumps(urls))
                    else:
                        print(json.dumps([]))
                except:
                    print(source_json)
            else:
                print(json.dumps([]))
        else:
            print(json.dumps([]))
    else:
        print(json.dumps({'error': 'Bilinmeyen komut'}))
