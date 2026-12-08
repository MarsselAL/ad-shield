/*
 * Scam shield, lookalike-domain check: is a page's host made to look like a well-known brand's
 * site? Pure (no chrome.*, no DOM, no network), so it runs in the service worker
 * (src/background/scamshield.js, next to the phishing-list check), the warning page (brand names)
 * and the jsc tests (tests/lookalike.test.js with tests/fixtures/lookalike/).
 *
 * BRANDS: ~120 brands that phishing copies (banks, payments, big tech, shops, delivery, exchanges,
 * wallets, DeFi, NFT markets), each with the labels it is known by and its official registrable
 * domains. A host that is one of those domains or under one is never flagged.
 *
 * check(host) looks at the host's registrable label (the label before the public suffix: "paypa1"
 * in paypa1.com, "metamask-wallet" in metamask-wallet.vercel.app; a short built-in list of
 * hosting suffixes and the co.uk-like rule of src/shared/phishset.js stand in for the Public
 * Suffix List) and at its subdomain labels:
 *   lookalike  after punycode decoding, the confusable skeleton (Cyrillic / Greek / Armenian
 *              look-alike letters and accented letters to ASCII, 0 -> o, 1 -> l, rn -> m,
 *              vv -> w, hyphens dropped) equals a brand label while the label itself is not the
 *              brand label: pаypal (Cyrillic a), paypa1, rnicrosoft, pay-pal;
 *   typo       Damerau-Levenshtein distance 1 (one letter added, dropped, changed, or two
 *              neighbours swapped) to a brand label of 5+ letters: paypl, amazom, coinbsae.
 *              Brands that are everyday words (apple, chase, steam, ledger ...) skip this, and
 *              known real words next to a brand (paypay, email, cloud ...) are exempt;
 *   combo      the label is a brand plus only keywords and filler words, at least one keyword
 *              (login, verify, support, wallet, airdrop, claim, secure, account, update,
 *              recover, connect, help, and a few more such as signin, refund, delivery):
 *              paypal-login, metamasksupport, secure-chase-verify, coinbase-wallet-connect.
 *              Brands of 3 letters only count as a hyphen-separated word (dhl-delivery);
 *   subdomain  a subdomain spells a brand's official domain (paypal.com.account-check.xyz) or is
 *              itself a combo (metamask-verify.example-host.com).
 * An exact brand label on another top-level domain (paypal.de, apple.news, binance.us) is not
 * flagged: brands own many of them and others are legitimate.
 *
 * Result: null, or { brand, name, official, reason, entry } where entry is the registrable domain
 * the warning names and "Continue anyway" remembers.
 */
(function (root) {
  'use strict';
  var ns = root.__TAS__ = root.__TAS__ || {};

  // [id, display name, labels, official registrable domains, options]
  //   options.word: an everyday word (no typo check);  options.not: real labels one typo away.
  var B = [
    // payments, banks, brokers
    ['paypal', 'PayPal', ['paypal'], ['paypal.com', 'paypal.me', 'paypal-community.com', 'paypalobjects.com', 'paypal.co.uk', 'paypal.de', 'paypal.fr'], { not: ['paypay'] }],
    ['venmo', 'Venmo', ['venmo'], ['venmo.com'], { word: 1 }],
    ['cashapp', 'Cash App', ['cashapp'], ['cash.app', 'cashapp.com', 'squareup.com'], {}],
    ['zelle', 'Zelle', ['zelle', 'zellepay'], ['zellepay.com', 'zelle.com'], { word: 1 }],
    ['stripe', 'Stripe', ['stripe'], ['stripe.com', 'stripe.network'], { word: 1 }],
    ['klarna', 'Klarna', ['klarna'], ['klarna.com'], {}],
    ['revolut', 'Revolut', ['revolut'], ['revolut.com', 'revolut.me'], {}],
    ['monzo', 'Monzo', ['monzo'], ['monzo.com'], { word: 1 }],
    ['payoneer', 'Payoneer', ['payoneer'], ['payoneer.com'], {}],
    ['skrill', 'Skrill', ['skrill'], ['skrill.com'], { word: 1 }],
    ['westernunion', 'Western Union', ['westernunion'], ['westernunion.com', 'wu.com'], {}],
    ['moneygram', 'MoneyGram', ['moneygram'], ['moneygram.com'], {}],
    ['mastercard', 'Mastercard', ['mastercard'], ['mastercard.com', 'mastercard.us', 'mastercard.co.uk'], {}],
    ['amex', 'American Express', ['americanexpress', 'amex'], ['americanexpress.com', 'amex.com', 'aexp.com'], {}],
    ['chase', 'Chase', ['chase'], ['chase.com', 'chase.co.uk', 'jpmorganchase.com', 'jpmorgan.com'], { word: 1 }],
    ['bofa', 'Bank of America', ['bankofamerica', 'bofa'], ['bankofamerica.com', 'bofa.com', 'mbna.com'], {}],
    ['wellsfargo', 'Wells Fargo', ['wellsfargo'], ['wellsfargo.com', 'wf.com', 'wellsfargoadvisors.com'], {}],
    ['citi', 'Citi', ['citibank', 'citi'], ['citi.com', 'citibank.com', 'citigroup.com', 'citibankonline.com'], {}],
    ['capitalone', 'Capital One', ['capitalone'], ['capitalone.com', 'capitalone.co.uk'], {}],
    ['usbank', 'U.S. Bank', ['usbank'], ['usbank.com'], {}],
    ['usaa', 'USAA', ['usaa'], ['usaa.com'], {}],
    ['navyfederal', 'Navy Federal', ['navyfederal'], ['navyfederal.org'], {}],
    ['schwab', 'Charles Schwab', ['schwab'], ['schwab.com'], {}],
    ['fidelity', 'Fidelity', ['fidelity'], ['fidelity.com'], { word: 1 }],
    ['vanguard', 'Vanguard', ['vanguard'], ['vanguard.com'], { word: 1 }],
    ['robinhood', 'Robinhood', ['robinhood'], ['robinhood.com'], { word: 1 }],
    ['etrade', 'E*TRADE', ['etrade'], ['etrade.com'], { word: 1 }],
    ['hsbc', 'HSBC', ['hsbc'], ['hsbc.com', 'hsbc.co.uk', 'hsbc.com.hk', 'hsbc.fr', 'us.hsbc.com'], {}],
    ['barclays', 'Barclays', ['barclays', 'barclaycard'], ['barclays.co.uk', 'barclays.com', 'barclaycard.co.uk', 'barclaycard.com'], {}],
    ['santander', 'Santander', ['santander'], ['santander.co.uk', 'santander.com', 'santanderbank.com', 'santander.com.br', 'santander.es'], {}],
    ['lloyds', 'Lloyds Bank', ['lloydsbank'], ['lloydsbank.com', 'lloyds.com', 'lloydsbankinggroup.com'], {}],
    ['natwest', 'NatWest', ['natwest'], ['natwest.com'], {}],
    ['halifax', 'Halifax', ['halifax'], ['halifax.co.uk'], { word: 1 }],
    ['bnpparibas', 'BNP Paribas', ['bnpparibas'], ['bnpparibas.com', 'bnpparibas.fr', 'mabanque.bnpparibas'], {}],
    ['deutschebank', 'Deutsche Bank', ['deutschebank'], ['db.com', 'deutsche-bank.de', 'deutschebank.com'], {}],
    ['commerzbank', 'Commerzbank', ['commerzbank'], ['commerzbank.de', 'commerzbank.com'], {}],
    ['scotiabank', 'Scotiabank', ['scotiabank'], ['scotiabank.com'], {}],
    ['rbc', 'RBC Royal Bank', ['rbcroyalbank'], ['rbcroyalbank.com', 'rbc.com'], {}],
    ['commbank', 'CommBank', ['commbank'], ['commbank.com.au'], { not: ['combank'] }],
    ['westpac', 'Westpac', ['westpac'], ['westpac.com.au', 'westpac.co.nz'], {}],
    ['nubank', 'Nubank', ['nubank'], ['nubank.com.br', 'nu.com.mx'], {}],
    ['bradesco', 'Bradesco', ['bradesco'], ['bradesco.com.br'], {}],
    ['mercadopago', 'Mercado Pago', ['mercadopago', 'mercadolibre', 'mercadolivre'], ['mercadopago.com', 'mercadolibre.com', 'mercadolivre.com.br', 'mercadopago.com.br', 'mercadolibre.com.mx', 'mercadopago.com.ar'], {}],
    ['sberbank', 'Sberbank', ['sberbank'], ['sberbank.ru', 'sber.ru', 'sberbank.com'], {}],
    ['tinkoff', 'T-Bank (Tinkoff)', ['tinkoff'], ['tinkoff.ru', 'tbank.ru'], {}],
    ['paytm', 'Paytm', ['paytm'], ['paytm.com', 'paytm.in'], {}],
    ['phonepe', 'PhonePe', ['phonepe'], ['phonepe.com'], {}],
    ['icicibank', 'ICICI Bank', ['icicibank'], ['icicibank.com'], {}],
    ['hdfcbank', 'HDFC Bank', ['hdfcbank'], ['hdfcbank.com'], {}],
    // big tech, mail, social
    ['google', 'Google', ['google'], ['google.com', 'google.co.uk', 'google.de', 'googleapis.com', 'gstatic.com', 'googleusercontent.com', 'withgoogle.com', 'g.co', 'goo.gl', 'google.dev', 'googleblog.com'], { not: ['googly', 'goggle', 'googol', 'googles'] }],
    ['gmail', 'Gmail', ['gmail'], ['gmail.com', 'google.com'], { not: ['email', 'kmail', 'mail', 'gmai'] }],
    ['youtube', 'YouTube', ['youtube'], ['youtube.com', 'youtu.be', 'youtube-nocookie.com', 'ytimg.com', 'youtubekids.com'], {}],
    ['apple', 'Apple', ['apple', 'appleid'], ['apple.com', 'icloud.com', 'apple.news', 'cdn-apple.com', 'mzstatic.com', 'apple.co'], { word: 1 }],
    ['icloud', 'iCloud', ['icloud'], ['icloud.com', 'apple.com'], { not: ['cloud', 'icloudy'] }],
    ['microsoft', 'Microsoft', ['microsoft', 'microsoftonline', 'office365', 'onedrive', 'sharepoint', 'microsoft365'],
      ['microsoft.com', 'microsoftonline.com', 'live.com', 'outlook.com', 'office.com', 'office365.com', 'office.net', 'windows.com',
        'windowsupdate.com', 'msn.com', 'bing.com', 'xbox.com', 'azure.com', 'sharepoint.com', 'onedrive.com', 'skype.com', 'msft.net',
        'microsoft365.com', 'msauth.net', 'msftauth.net', 'aka.ms', 'microsoftstore.com', 'msecnd.net', 'azureedge.net', 'visualstudio.com'], {}],
    ['outlook', 'Outlook', ['outlook', 'hotmail'], ['outlook.com', 'live.com', 'hotmail.com', 'microsoft.com', 'office.com'], { word: 1 }],
    ['xbox', 'Xbox', ['xbox'], ['xbox.com', 'microsoft.com'], {}],
    ['amazon', 'Amazon', ['amazon'], ['amazon.com', 'amazon.co.uk', 'amazon.de', 'amazonaws.com', 'amazon.dev', 'a2z.com', 'media-amazon.com', 'ssl-images-amazon.com', 'amazontrust.com', 'amazon.jobs', 'primevideo.com', 'audible.com', 'aboutamazon.com'], { not: ['amazona', 'amazin', 'amazone'] }],
    ['netflix', 'Netflix', ['netflix'], ['netflix.com', 'nflxvideo.net', 'nflximg.net', 'netflix.net'], {}],
    ['facebook', 'Facebook', ['facebook'], ['facebook.com', 'fb.com', 'fbcdn.net', 'facebook.net', 'messenger.com', 'meta.com', 'fb.me'], {}],
    ['instagram', 'Instagram', ['instagram'], ['instagram.com', 'cdninstagram.com', 'ig.me'], {}],
    ['whatsapp', 'WhatsApp', ['whatsapp'], ['whatsapp.com', 'whatsapp.net', 'wa.me'], {}],
    ['twitter', 'X (Twitter)', ['twitter'], ['twitter.com', 'x.com', 'twimg.com', 't.co'], { not: ['twister', 'titter', 'witter'] }],
    ['linkedin', 'LinkedIn', ['linkedin'], ['linkedin.com', 'licdn.com', 'lnkd.in'], {}],
    ['tiktok', 'TikTok', ['tiktok'], ['tiktok.com', 'tiktokv.com', 'tiktokcdn.com', 'tiktokcdn-us.com'], { not: ['tiktak', 'ticktok'] }],
    ['snapchat', 'Snapchat', ['snapchat'], ['snapchat.com', 'snap.com'], {}],
    ['telegram', 'Telegram', ['telegram'], ['telegram.org', 't.me', 'telegram.me', 'telegra.ph'], { not: ['telegra', 'telegraf', 'telegrams'] }],
    ['discord', 'Discord', ['discord'], ['discord.com', 'discord.gg', 'discordapp.com', 'discord.media', 'discordapp.net', 'discord.new'], { not: ['discard'] }],
    ['steam', 'Steam', ['steampowered', 'steamcommunity', 'steam'], ['steampowered.com', 'steamcommunity.com', 'steamstatic.com', 'steamgames.com', 'steamusercontent.com', 'steam.tv', 'steamchina.com'], { word: 1 }],
    ['github', 'GitHub', ['github'], ['github.com', 'githubusercontent.com', 'githubassets.com', 'github.dev', 'githubstatus.com'], {}],
    ['dropbox', 'Dropbox', ['dropbox'], ['dropbox.com', 'dropboxusercontent.com', 'db.tt', 'dropboxapi.com'], {}],
    ['adobe', 'Adobe', ['adobe'], ['adobe.com', 'adobelogin.com', 'adobe.io', 'typekit.net'], { word: 1 }],
    ['docusign', 'DocuSign', ['docusign'], ['docusign.com', 'docusign.net'], {}],
    ['yahoo', 'Yahoo', ['yahoo'], ['yahoo.com', 'yahoo.co.jp', 'yimg.com', 'yahoo.net'], { not: ['wahoo', 'yahoos'] }],
    ['protonmail', 'Proton Mail', ['protonmail'], ['protonmail.com', 'proton.me', 'protonmail.ch'], {}],
    ['openai', 'OpenAI / ChatGPT', ['openai', 'chatgpt'], ['openai.com', 'chatgpt.com', 'oaistatic.com', 'oaiusercontent.com'], { not: ['openal'] }],
    ['zoom', 'Zoom', ['zoom'], ['zoom.us', 'zoom.com', 'zoomgov.com'], { word: 1 }],
    ['spotify', 'Spotify', ['spotify'], ['spotify.com', 'scdn.co', 'spotifycdn.com'], {}],
    ['salesforce', 'Salesforce', ['salesforce'], ['salesforce.com', 'force.com', 'salesforce-sites.com'], {}],
    ['shopify', 'Shopify', ['shopify'], ['shopify.com', 'shopifycdn.com', 'shop.app'], {}],
    ['yandex', 'Yandex', ['yandex'], ['yandex.ru', 'yandex.com', 'ya.ru', 'yandex.net'], {}],
    ['naver', 'Naver', ['naver'], ['naver.com', 'naver.net'], { word: 1 }],
    ['kakao', 'Kakao', ['kakao', 'kakaotalk'], ['kakao.com', 'kakaocorp.com', 'daum.net'], {}],
    ['rakuten', 'Rakuten', ['rakuten'], ['rakuten.co.jp', 'rakuten.com', 'rakuten-bank.co.jp', 'rakuten-card.co.jp'], {}],
    // shops, delivery, telecom, games
    ['ebay', 'eBay', ['ebay'], ['ebay.com', 'ebay.co.uk', 'ebay.de', 'ebayimg.com', 'ebaystatic.com'], {}],
    ['walmart', 'Walmart', ['walmart'], ['walmart.com', 'walmartimages.com', 'walmart.ca'], {}],
    ['costco', 'Costco', ['costco'], ['costco.com', 'costco.ca', 'costco.co.uk'], {}],
    ['bestbuy', 'Best Buy', ['bestbuy'], ['bestbuy.com', 'bestbuy.ca'], {}],
    ['alibaba', 'Alibaba', ['alibaba', 'aliexpress'], ['alibaba.com', 'aliexpress.com', 'aliexpress.us', 'alicdn.com', 'alipay.com', 'aliyun.com', 'taobao.com', 'tmall.com'], {}],
    ['etsy', 'Etsy', ['etsy'], ['etsy.com', 'etsystatic.com'], {}],
    ['airbnb', 'Airbnb', ['airbnb'], ['airbnb.com', 'airbnb.co.uk', 'muscache.com'], {}],
    ['booking', 'Booking.com', ['booking'], ['booking.com', 'bstatic.com'], { word: 1 }],
    ['fedex', 'FedEx', ['fedex'], ['fedex.com'], {}],
    ['usps', 'USPS', ['usps'], ['usps.com', 'usps.gov'], {}],
    ['dhl', 'DHL', ['dhl'], ['dhl.com', 'dhl.de', 'dhl.co.uk', 'dhlparcel.nl', 'dhl.fr'], {}],
    ['ups', 'UPS', ['ups'], ['ups.com'], {}],
    ['royalmail', 'Royal Mail', ['royalmail'], ['royalmail.com', 'royalmail.co.uk'], {}],
    ['irs', 'IRS', ['irs'], ['irs.gov'], {}],
    ['verizon', 'Verizon', ['verizon'], ['verizon.com', 'verizonwireless.com', 'vzw.com'], {}],
    ['tmobile', 'T-Mobile', ['tmobile'], ['t-mobile.com', 'tmobile.com', 't-mobile.de'], { not: ['mobile', 'imobile'] }],
    ['xfinity', 'Xfinity', ['xfinity', 'comcast'], ['xfinity.com', 'comcast.com', 'comcast.net'], {}],
    ['roblox', 'Roblox', ['roblox'], ['roblox.com', 'rbxcdn.com'], {}],
    ['epicgames', 'Epic Games', ['epicgames'], ['epicgames.com', 'unrealengine.com', 'fortnite.com'], {}],
    ['nintendo', 'Nintendo', ['nintendo'], ['nintendo.com', 'nintendo.net', 'nintendo.co.jp', 'nintendo.co.uk'], {}],
    ['playstation', 'PlayStation', ['playstation'], ['playstation.com', 'playstation.net', 'sonyentertainmentnetwork.com'], {}],
    ['disneyplus', 'Disney+', ['disneyplus'], ['disneyplus.com', 'disney.com', 'go.com'], {}],
    // crypto: exchanges, wallets, DeFi, NFT, explorers
    ['binance', 'Binance', ['binance'], ['binance.com', 'binance.us', 'binance.org', 'bnbchain.org', 'binance.info', 'binance.vision'], { not: ['finance'] }],
    ['coinbase', 'Coinbase', ['coinbase'], ['coinbase.com', 'cbhq.net', 'coinbase.us', 'base.org'], {}],
    ['kraken', 'Kraken', ['kraken'], ['kraken.com', 'kraken.io'], { word: 1 }],
    ['kucoin', 'KuCoin', ['kucoin'], ['kucoin.com'], {}],
    ['bybit', 'Bybit', ['bybit'], ['bybit.com', 'bybitglobal.com'], {}],
    ['okx', 'OKX', ['okx'], ['okx.com', 'okex.com'], {}],
    ['bitget', 'Bitget', ['bitget'], ['bitget.com'], {}],
    ['bitfinex', 'Bitfinex', ['bitfinex'], ['bitfinex.com'], {}],
    ['bitstamp', 'Bitstamp', ['bitstamp'], ['bitstamp.net'], {}],
    ['gemini', 'Gemini', ['gemini'], ['gemini.com'], { word: 1 }],
    ['bitpanda', 'Bitpanda', ['bitpanda'], ['bitpanda.com'], {}],
    ['upbit', 'Upbit', ['upbit'], ['upbit.com'], {}],
    ['metamask', 'MetaMask', ['metamask'], ['metamask.io', 'consensys.io', 'consensys.net'], {}],
    ['rabby', 'Rabby Wallet', ['rabby'], ['rabby.io', 'debank.com'], { word: 1 }],
    ['phantom', 'Phantom', ['phantom'], ['phantom.app', 'phantom.com'], { word: 1 }],
    ['trustwallet', 'Trust Wallet', ['trustwallet'], ['trustwallet.com'], {}],
    ['ledger', 'Ledger', ['ledger', 'ledgerlive'], ['ledger.com', 'ledgerwallet.com', 'ledger.fr'], { word: 1 }],
    ['trezor', 'Trezor', ['trezor'], ['trezor.io'], { not: ['tresor'] }],
    ['exodus', 'Exodus', ['exodus'], ['exodus.com', 'exodus.io'], { word: 1 }],
    ['walletconnect', 'WalletConnect', ['walletconnect'], ['walletconnect.com', 'walletconnect.org', 'walletconnect.network', 'reown.com'], {}],
    ['uniswap', 'Uniswap', ['uniswap'], ['uniswap.org', 'uniswap.com'], {}],
    ['opensea', 'OpenSea', ['opensea'], ['opensea.io'], {}],
    ['pancakeswap', 'PancakeSwap', ['pancakeswap'], ['pancakeswap.finance'], {}],
    ['sushiswap', 'SushiSwap', ['sushiswap'], ['sushi.com'], {}],
    ['aave', 'Aave', ['aave'], ['aave.com'], {}],
    ['oneinch', '1inch', ['1inch'], ['1inch.io', '1inch.com'], {}],
    ['etherscan', 'Etherscan', ['etherscan'], ['etherscan.io', 'etherscan.com'], {}],
    ['magiceden', 'Magic Eden', ['magiceden'], ['magiceden.io'], {}],
    ['arbitrum', 'Arbitrum', ['arbitrum'], ['arbitrum.io', 'arbitrum.foundation'], {}],
    ['solana', 'Solana', ['solana'], ['solana.com', 'solana.org'], { not: ['solano'] }],
    ['ethereum', 'Ethereum', ['ethereum'], ['ethereum.org'], {}],
    ['rarible', 'Rarible', ['rarible'], ['rarible.com'], {}],
    ['coinmarketcap', 'CoinMarketCap', ['coinmarketcap'], ['coinmarketcap.com'], {}],
    ['coingecko', 'CoinGecko', ['coingecko'], ['coingecko.com'], {}],
    ['debank', 'DeBank', ['debank'], ['debank.com'], { not: ['debunk'] }]
  ];

  var KEYWORDS = ' login logon signin verify verification verifications validate validation support wallet wallets airdrop airdrops claim claims secure security' +
    ' account accounts update updates recover recovery restore connect help unlock sync auth authenticate refund refunds delivery redelivery' +
    ' tracking parcel reward rewards giveaway ';
  var FILLER = ' my app apps web www online official service services center centre team portal page site info mail inbox us uk en id io com net' +
    ' org co hq now live new dapp defi web3 nft nfts token tokens swap bridge pro network mobile desk helpdesk care customer client user users' +
    ' member members sign in on to get go check alert alerts notice notify notification billing pay payment payments gift free event x hub chat' +
    ' access safe protect protection fix review migrate migration staking stake mint presale approval approve revoke sso the and of a ';

  // Hosting and shared suffixes: the label before them is the site's own (like the Public Suffix List).
  var SHARED = ['github.io', 'gitlab.io', 'vercel.app', 'netlify.app', 'pages.dev', 'workers.dev', 'web.app', 'firebaseapp.com',
    'herokuapp.com', 'appspot.com', 'blogspot.com', 'wordpress.com', 'wixsite.com', 'weebly.com', 'glitch.me', 'repl.co', 'replit.app',
    'onrender.com', 'fly.dev', 'azurewebsites.net', 'cloudfront.net', 'amplifyapp.com', 'surge.sh', 'ngrok.io', 'ngrok-free.app',
    'ngrok.app', 'trycloudflare.com', 'framer.website', 'framer.app', 'webflow.io', 'carrd.co', 'godaddysites.com', 'square.site',
    'myshopify.com', 'gitbook.io', 'notion.site', 'r2.dev', 'firebaseio.com', 'translate.goog', 'blob.core.windows.net',
    's3.amazonaws.com', 'readthedocs.io', 'substack.com', 'tumblr.com', 'medium.com', 'bitbucket.io', 'pythonanywhere.com', 'deno.dev',
    'railway.app', 'up.railway.app', 'mybluehost.me', '000webhostapp.com', 'weeblysite.com', 'sites.google.com', 'ipns.dweb.link',
    'ipfs.dweb.link', 'on.fleek.co', 'fleek.app', 'arweave.net', 'teachable.com', 'jimdosite.com', 'webnode.page', 'yolasite.com',
    'strikingly.com', 'my.canva.site', 'canva.site', 'zohosites.com', 'wcomhost.com', 'business.site', 'hubspotpagebuilder.com'];
  var SLD = ' ac co com edu gob gov gv ltd mil ne net nhs nic or org plc sch ';

  var CONFUSE = {
    // Cyrillic
    'а': 'a', 'в': 'b', 'е': 'e', 'ё': 'e', 'о': 'o', 'р': 'p', 'с': 'c', 'у': 'y', 'х': 'x',
    'і': 'i', 'ї': 'i', 'ј': 'j', 'ѕ': 's', 'һ': 'h', 'ԁ': 'd', 'ԛ': 'q', 'ԝ': 'w', 'ӏ': 'l',
    'к': 'k', 'м': 'm', 'ь': 'b', 'т': 't', 'п': 'n', 'и': 'u', 'ґ': 'r', 'г': 'r',
    // Greek
    'α': 'a', 'ο': 'o', 'ν': 'v', 'ρ': 'p', 'τ': 't', 'ι': 'i', 'κ': 'k', 'υ': 'u', 'χ': 'x',
    'ε': 'e', 'ϲ': 'c', 'η': 'n', 'ω': 'w', 'γ': 'y', 'μ': 'u',
    // Armenian
    'օ': 'o', 'ս': 'u', 'ո': 'n', 'հ': 'h', 'ց': 'g', 'զ': 'q', 'ա': 'w', 'մ': 'u',
    // Latin look-alikes
    'ɡ': 'g', 'ı': 'i', 'ɩ': 'i', 'ℓ': 'l', 'ł': 'l', 'ø': 'o', 'đ': 'd', 'ħ': 'h', 'ƀ': 'b',
    'ƈ': 'c', 'ɗ': 'd', 'ɐ': 'a', 'ɑ': 'a', 'ɣ': 'y', 'ʏ': 'y', 'ɴ': 'n', 'ʀ': 'r', 'ᴏ': 'o',
    'ᴜ': 'u', 'ᴠ': 'v', 'ᴡ': 'w', 'ᴢ': 'z', 'ß': 'b', 'ĸ': 'k',
    // digits that pass for letters
    '0': 'o', '1': 'l'
  };

  function hasWord(list, w) { return w.length > 0 && list.indexOf(' ' + w + ' ') !== -1; }

  // ------------------------------------------------------------------ punycode (RFC 3492)
  function adapt(delta, num, first) {
    delta = first ? Math.floor(delta / 700) : delta >> 1;
    delta += Math.floor(delta / num);
    var k = 0;
    while (delta > 455) { delta = Math.floor(delta / 35); k += 36; }
    return k + Math.floor(36 * delta / (delta + 38));
  }

  /** "xn--pypal-4ve" -> "pаypal"; other labels unchanged; null when the encoding is broken. */
  function decodeLabel(label) {
    if (label.slice(0, 4) !== 'xn--') return label;
    var s = label.slice(4);
    var out = [];
    var b = s.lastIndexOf('-');
    if (b < 0) b = 0;
    for (var j = 0; j < b; j++) {
      if (s.charCodeAt(j) >= 0x80) return null;
      out.push(s.charCodeAt(j));
    }
    var n = 128, i = 0, bias = 72;
    for (var idx = b > 0 ? b + 1 : 0; idx < s.length;) {
      var oldi = i, w = 1;
      for (var k = 36; ; k += 36) {
        if (idx >= s.length) return null;
        var c = s.charCodeAt(idx++);
        var d = c - 48 < 10 ? c - 22 : c - 97 < 26 ? c - 97 : c - 65 < 26 ? c - 65 : 36;
        if (d >= 36) return null;
        i += d * w;
        var t = k <= bias ? 1 : k >= bias + 26 ? 26 : k - bias;
        if (d < t) break;
        w *= 36 - t;
        if (w > 1e12) return null;
      }
      var len = out.length + 1;
      bias = adapt(i - oldi, len, oldi === 0);
      n += Math.floor(i / len);
      i %= len;
      if (n > 0x10ffff) return null;
      out.splice(i, 0, n);
      i++;
    }
    try { return String.fromCodePoint.apply(null, out); } catch (e) { return null; }
  }

  // ------------------------------------------------------------------ skeletons and distance
  function fold(label) {
    var s = label;
    try { s = s.normalize('NFKD'); } catch (e) { /* old engine */ }
    s = s.replace(/[̀-ͯ]/g, '').toLowerCase();
    var out = '';
    for (var i = 0; i < s.length; i++) {
      var ch = s.charAt(i);
      out += Object.prototype.hasOwnProperty.call(CONFUSE, ch) && ch !== '0' && ch !== '1' ? CONFUSE[ch] : ch;
    }
    return out;
  }

  /** Letters only folded (digits kept), hyphens dropped: for brand + word splitting. */
  function plain(label) { return fold(label).replace(/-/g, ''); }

  /** The confusable skeleton: plain() plus 0 -> o, 1 -> l, rn -> m, vv -> w. */
  function skeleton(label) {
    return plain(label).replace(/0/g, 'o').replace(/1/g, 'l').replace(/rn/g, 'm').replace(/vv/g, 'w');
  }

  /** Damerau-Levenshtein (optimal string alignment) distance, or 2 when it is surely above 1. */
  function dl1(a, b) {
    if (a === b) return 0;
    var la = a.length, lb = b.length;
    if (Math.abs(la - lb) > 1) return 2;
    var i = 0;
    while (i < la && i < lb && a.charAt(i) === b.charAt(i)) i++;
    if (la === lb) {
      if (a.slice(i + 1) === b.slice(i + 1)) return 1;                                   // one changed
      if (a.charAt(i) === b.charAt(i + 1) && a.charAt(i + 1) === b.charAt(i) && a.slice(i + 2) === b.slice(i + 2)) return 1;   // swapped
      return 2;
    }
    if (la > lb) return a.slice(i + 1) === b.slice(i) ? 1 : 2;                          // one added
    return a.slice(i) === b.slice(i + 1) ? 1 : 2;                                       // one dropped
  }

  /** Can text be cut into dictionary words and digit runs? Returns the number of keywords + 1, or 0 when not. */
  function segment(text) {
    if (!text) return 1;
    var best = [1];   // best[i]: (keywords in text[0:i]) + 1, 0 = impossible
    for (var i = 1; i <= text.length; i++) {
      best[i] = 0;
      for (var j = Math.max(0, i - 16); j < i; j++) {
        if (!best[j]) continue;
        var w = text.slice(j, i);
        var score = 0;
        if (/^[0-9]+$/.test(w)) score = best[j];
        else if (hasWord(KEYWORDS, w)) score = best[j] + 1;
        else if (hasWord(FILLER, w)) score = best[j];
        if (score > best[i]) best[i] = score;
      }
    }
    return best[text.length];
  }

  // ------------------------------------------------------------------ brands
  var brands = B.map(function (r) {
    return {
      id: r[0], name: r[1], labels: r[2], domains: r[3], word: !!r[4].word, not: r[4].not || [],
      skels: r[2].map(skeleton), plains: r[2].map(plain)
    };
  });
  var byId = {};
  var officialMap = {};
  brands.forEach(function (b) {
    byId[b.id] = b;
    b.domains.forEach(function (d) { officialMap[d] = b.id; });
  });

  /** The brand whose official domain the host is or is under, or null. */
  function officialOf(host) {
    var parts = host.split('.');
    for (var i = 0; i < parts.length - 1; i++) {
      var id = officialMap[parts.slice(i).join('.')];
      if (id) return id;
    }
    return null;
  }

  /** "a.b.example.co.uk" -> { reg: "example.co.uk", label: "example", sub: ["a", "b"] }, or null. */
  function split(host) {
    var parts = host.split('.');
    if (parts.length < 2) return null;
    var n = 2;
    for (var s = 0; s < SHARED.length; s++) {
      var suf = SHARED[s];
      if (host.length > suf.length && host.slice(-suf.length - 1) === '.' + suf) {
        n = suf.split('.').length + 1;
        break;
      }
    }
    if (n === 2 && parts.length >= 3 && parts[parts.length - 1].length === 2 && hasWord(SLD, parts[parts.length - 2])) n = 3;
    if (parts.length < n) return null;
    return { reg: parts.slice(-n).join('.'), label: parts[parts.length - n], sub: parts.slice(0, parts.length - n), shared: s < SHARED.length };
  }

  /** Brand + only keywords / filler / digits (at least one keyword) in a label: the brand, or null. */
  function combo(label) {
    var p = plain(label), sk = skeleton(label);
    var tokens = fold(label).split('-');
    for (var i = 0; i < brands.length; i++) {
      var b = brands[i];
      for (var j = 0; j < b.labels.length; j++) {
        var L = b.plains[j];
        if (L.length < 4) {
          // short brands: only as a whole hyphen-separated word
          var at = tokens.indexOf(L);
          if (at === -1 || tokens.length < 2) continue;
          var rest = tokens.slice(0, at).concat(tokens.slice(at + 1)).join('');
          if (segment(rest) > 1) return b;
          continue;
        }
        var texts = [[p, L], [sk, b.skels[j]]];
        for (var t = 0; t < texts.length; t++) {
          var s = texts[t][0], w = texts[t][1];
          var k = s.indexOf(w);
          if (k === -1 || s === w) continue;
          var left = s.slice(0, k), right = s.slice(k + w.length);
          var a = segment(left), c = segment(right);
          if (a && c && a + c > 2) return b;
        }
      }
    }
    return null;
  }

  function lookalikeOf(label) {
    var dec = decodeLabel(label);
    if (dec === null) return null;
    var sk = skeleton(dec);
    var pl = plain(dec);
    for (var i = 0; i < brands.length; i++) {
      var b = brands[i];
      if (b.not.indexOf(dec) !== -1) continue;
      for (var j = 0; j < b.labels.length; j++) {
        var L = b.labels[j];
        if (dec === L) return null;                      // the brand's own word on another domain
        if (sk === b.skels[j] && L.length >= 4) return { b: b, reason: 'lookalike' };
        if (!b.word && L.length >= 5 && /^[a-z0-9-]+$/.test(dec) && (dl1(pl, b.plains[j]) === 1 || dl1(sk, b.skels[j]) === 1)) {
          return { b: b, reason: 'typo' };
        }
      }
    }
    return null;
  }

  function result(b, reason, reg) {
    return { brand: b.id, name: b.name, official: b.domains[0], reason: reason, entry: reg };
  }

  /** See the header. host: lowercase ASCII (punycode) host name as Chrome reports it. */
  function check(host) {
    if (typeof host !== 'string' || host.length > 253 || !/^[a-z0-9.-]+$/.test(host)) return null;
    if (/^[0-9.]+$/.test(host)) return null;
    var sp = split(host);
    if (!sp) return null;
    // on shared hosting (x.github.io, x.s3.amazonaws.com) only a listed site itself is official
    if (sp.shared ? officialMap[sp.reg] : officialOf(host)) return null;
    var lab = decodeLabel(sp.label);
    if (lab === null) return null;
    var hit = lookalikeOf(sp.label);
    if (hit) return result(hit.b, hit.reason, sp.reg);
    var cb = combo(lab);
    if (cb) return result(cb, 'combo', sp.reg);
    if (sp.sub.length) {
      var subs = sp.sub.map(function (x) { var d = decodeLabel(x); return d === null ? x : d; });
      var joined = '.' + subs.join('.') + '.';
      for (var i = 0; i < brands.length; i++) {
        var b = brands[i];
        for (var j = 0; j < b.domains.length; j++) {
          if (joined.indexOf('.' + b.domains[j] + '.') !== -1) return result(b, 'subdomain', sp.reg);
        }
      }
      for (var k = 0; k < subs.length; k++) {
        var c2 = combo(subs[k]);
        if (c2) return result(c2, 'subdomain', sp.reg);
      }
    }
    return null;
  }

  function brand(id) {
    var b = byId[id];
    return b ? { id: b.id, name: b.name, official: b.domains[0], domains: b.domains.slice() } : null;
  }

  ns.lookalike = {
    BRAND_COUNT: brands.length,
    check: check,
    brand: brand,
    decodeLabel: decodeLabel,
    skeleton: skeleton,
    dl1: dl1,
    split: split
  };
})(typeof globalThis !== 'undefined' ? globalThis : this);
