# Changelog

## [1.11.1](https://github.com/iumalabs/clipfeed/compare/v1.11.0...v1.11.1) (2026-12-29)


### Bug Fixes

* **scripts:** repair articles with very long texts ([#266](https://github.com/iumalabs/clipfeed/issues/266)) ([1622edb](https://github.com/iumalabs/clipfeed/commit/1622edbb5ad628a965456414ee09251923abecb5))

## [1.11.0](https://github.com/iumalabs/clipfeed/compare/v1.10.0...v1.11.0) (2026-12-29)


### Features

* **pipeline:** read articles up to 100,000 characters ([#259](https://github.com/iumalabs/clipfeed/issues/259)) ([e904154](https://github.com/iumalabs/clipfeed/commit/e9041548bb2f84a6f052356d29a08d8f727a0981))


### Bug Fixes

* **faithfulness:** use Clef Flash as the default judge ([#263](https://github.com/iumalabs/clipfeed/issues/263)) ([0e41c77](https://github.com/iumalabs/clipfeed/commit/0e41c7744f0aecc26e058398ce91c8e090e2007a))

## [1.10.0](https://github.com/iumalabs/clipfeed/compare/v1.9.0...v1.10.0) (2026-12-29)


### Features

* **summary:** cover the message and every main point ([#258](https://github.com/iumalabs/clipfeed/issues/258)) ([d443c4a](https://github.com/iumalabs/clipfeed/commit/d443c4a36c453f40e773fe4ecd793532a8ba2c48))
* **summary:** write longer summaries for long articles ([#252](https://github.com/iumalabs/clipfeed/issues/252)) ([09c0305](https://github.com/iumalabs/clipfeed/commit/09c030575e8d83b4d573cc9998c196384a873045))


### Bug Fixes

* **extract:** read all pages of Phoronix reviews ([#242](https://github.com/iumalabs/clipfeed/issues/242)) ([ce76321](https://github.com/iumalabs/clipfeed/commit/ce76321bb6aab20bbd94350e09949ab00168d34f))
* **telegram:** post articles from the last 24 hours ([#244](https://github.com/iumalabs/clipfeed/issues/244)) ([5ee0548](https://github.com/iumalabs/clipfeed/commit/5ee054819fb55530e83133fb2b9fe86b96c373e7))
* **web:** credit the model that wrote the summary ([#249](https://github.com/iumalabs/clipfeed/issues/249)) ([4da38a4](https://github.com/iumalabs/clipfeed/commit/4da38a406fed49f82bd95c742c5147d3569867db))
* **web:** show the summary model to visitors ([#254](https://github.com/iumalabs/clipfeed/issues/254)) ([b2c48d0](https://github.com/iumalabs/clipfeed/commit/b2c48d0531004adba31ef25e2efb8a630813b2e0))
* **web:** show thehackernews.com under the Hacker News button ([#248](https://github.com/iumalabs/clipfeed/issues/248)) ([03952b5](https://github.com/iumalabs/clipfeed/commit/03952b5b96bdaa2519425312170f3b663e29996e))

## [1.9.0](https://github.com/iumalabs/clipfeed/compare/v1.8.2...v1.9.0) (2026-12-26)


### Features

* **telegram:** tell the owner when something breaks ([#240](https://github.com/iumalabs/clipfeed/issues/240)) ([a3004d4](https://github.com/iumalabs/clipfeed/commit/a3004d432b721f0f4e50735875042cc250c6a6fb))


### Bug Fixes

* **extract:** read article text that the extractor skipped ([#237](https://github.com/iumalabs/clipfeed/issues/237)) ([b856dcf](https://github.com/iumalabs/clipfeed/commit/b856dcf7a4dae8eb78409e3365c01757cc747e09))

## [1.8.2](https://github.com/iumalabs/clipfeed/compare/v1.8.1...v1.8.2) (2026-12-26)


### Bug Fixes

* **extract:** read the text of PDF articles ([#234](https://github.com/iumalabs/clipfeed/issues/234)) ([15385d7](https://github.com/iumalabs/clipfeed/commit/15385d7a9ca33f343c4e45578fdbefb9c1550fcb))

## [1.8.1](https://github.com/iumalabs/clipfeed/compare/v1.8.0...v1.8.1) (2026-12-25)


### Bug Fixes

* **extract:** drop the recent articles list from short posts ([#222](https://github.com/iumalabs/clipfeed/issues/222)) ([89ef66f](https://github.com/iumalabs/clipfeed/commit/89ef66fe3ac31c770b83a04d1a0200c36ca1bc45))
* **extract:** read all pages of multi-page articles ([#228](https://github.com/iumalabs/clipfeed/issues/228)) ([ae1d453](https://github.com/iumalabs/clipfeed/commit/ae1d4531b8e335f9874b4ce246a06bd4fbc6dd0b))
* **scripts:** read all pages of multi-page articles in the repair tool ([#232](https://github.com/iumalabs/clipfeed/issues/232)) ([c02c8ed](https://github.com/iumalabs/clipfeed/commit/c02c8edc8739327cfb9c4da432a169631551dc4d))
* **summarize:** drop malformed tags from model summaries ([#219](https://github.com/iumalabs/clipfeed/issues/219)) ([b7f6087](https://github.com/iumalabs/clipfeed/commit/b7f6087cca249d770abc812a9b6c8a218d90d0d6))

## [1.8.0](https://github.com/iumalabs/clipfeed/compare/v1.7.1...v1.8.0) (2026-12-24)


### Features

* **agent:** replace Tom's Hardware and LWN with TechSpot and Linuxiac ([#204](https://github.com/iumalabs/clipfeed/issues/204)) ([73329a5](https://github.com/iumalabs/clipfeed/commit/73329a5c7193efc78d430bb6c9f67e3612c8ee3b))
* **telegram:** link the source line to the original article ([#207](https://github.com/iumalabs/clipfeed/issues/207)) ([292ad41](https://github.com/iumalabs/clipfeed/commit/292ad41798b8ab4222e4693bd4417aa31e529fd8))


### Bug Fixes

* **extract:** keep split article bodies and ignore sidebars ([#215](https://github.com/iumalabs/clipfeed/issues/215)) ([862cbcc](https://github.com/iumalabs/clipfeed/commit/862cbcc6c69afb448c0862929e839acd3b850d2f))
* **web:** drop feed pages that belong to a previous filter ([#210](https://github.com/iumalabs/clipfeed/issues/210)) ([232e5d3](https://github.com/iumalabs/clipfeed/commit/232e5d335dc762a0271b7d572bae8fda9ef87060))

## [1.7.1](https://github.com/iumalabs/clipfeed/compare/v1.7.0...v1.7.1) (2026-12-24)


### Bug Fixes

* **deploy:** take instance values from repository variables instead of wrangler.toml ([#201](https://github.com/iumalabs/clipfeed/issues/201)) ([ac8c3b2](https://github.com/iumalabs/clipfeed/commit/ac8c3b278be2ca2b5ca58f6fe9e9840278cf1045))
* **pipeline:** extract text when a style element contains a comment opener ([#200](https://github.com/iumalabs/clipfeed/issues/200)) ([66be0bd](https://github.com/iumalabs/clipfeed/commit/66be0bd2169b2cf623dd3b3760544b3e3e5c5c08))

## [1.7.0](https://github.com/iumalabs/clipfeed/compare/v1.6.1...v1.7.0) (2026-12-23)


### Features

* **telegram:** alternate streams and add The Hacker News security stream ([#185](https://github.com/iumalabs/clipfeed/issues/185)) ([a035d83](https://github.com/iumalabs/clipfeed/commit/a035d83ff492917962755b85ec5a54d7901f0292))
* **web:** choose the pick of the day by relevance ([#188](https://github.com/iumalabs/clipfeed/issues/188)) ([e2a5ccf](https://github.com/iumalabs/clipfeed/commit/e2a5ccf5e1f922fb6793e82543100a686290ef4a))


### Bug Fixes

* **healing:** retry daily-limit failures after the budget resets ([#197](https://github.com/iumalabs/clipfeed/issues/197)) ([25e599b](https://github.com/iumalabs/clipfeed/commit/25e599b8c0075825f593459e6f116b891b1be017))
* raise the daily summary budget to 120 requests ([#192](https://github.com/iumalabs/clipfeed/issues/192)) ([2295963](https://github.com/iumalabs/clipfeed/commit/22959630a6990c9319e1b5a309c50f6e3776f032))
* **setup:** provision a fork's own resources instead of keeping upstream ids ([#186](https://github.com/iumalabs/clipfeed/issues/186)) ([4d6c3ec](https://github.com/iumalabs/clipfeed/commit/4d6c3ece1452676793985778a6b59b22e9d721d7))
* **summary:** enforce a response schema and replace the Scout fallback ([#195](https://github.com/iumalabs/clipfeed/issues/195)) ([ce102f9](https://github.com/iumalabs/clipfeed/commit/ce102f942029742b1271a9bc6edca4fa16eacc2d))
* **web:** handle Escape from the first painted frame of a dialog ([#187](https://github.com/iumalabs/clipfeed/issues/187)) ([0b365c2](https://github.com/iumalabs/clipfeed/commit/0b365c2ae3d2de702ca05190c07d720e905e6bc8))

## [1.6.1](https://github.com/iumalabs/clipfeed/compare/v1.6.0...v1.6.1) (2026-12-15)


### Bug Fixes

* **web:** center the footer ([#171](https://github.com/iumalabs/clipfeed/issues/171)) ([b39e3dc](https://github.com/iumalabs/clipfeed/commit/b39e3dcb0324ac01954c16cd5677086586481df1))

## [1.6.0](https://github.com/iumalabs/clipfeed/compare/v1.5.1...v1.6.0) (2026-12-15)


### Features

* **agent:** add dedicated Hacker News feed ([#163](https://github.com/iumalabs/clipfeed/issues/163)) ([2e5b28e](https://github.com/iumalabs/clipfeed/commit/2e5b28e7ec50eebc1d39a4b59214d0961c018b1c))
* **eval:** extract reusable versioned evaluation runner ([#164](https://github.com/iumalabs/clipfeed/issues/164)) ([cb8b564](https://github.com/iumalabs/clipfeed/commit/cb8b564b932e8cfcc256a0fcddbb32b1a2afccbf))
* **ranking:** use Clef Flash for article ranking ([#161](https://github.com/iumalabs/clipfeed/issues/161)) ([98da9b5](https://github.com/iumalabs/clipfeed/commit/98da9b529e37d90de278d16e3828ab5912bae826))
* **telegram:** add separate Hacker News drip queue ([#165](https://github.com/iumalabs/clipfeed/issues/165)) ([7fcd4c0](https://github.com/iumalabs/clipfeed/commit/7fcd4c03caf895369485bd60528bb9d1f0779096))


### Bug Fixes

* **web:** split footer into two lines ([#169](https://github.com/iumalabs/clipfeed/issues/169)) ([3c02456](https://github.com/iumalabs/clipfeed/commit/3c024568352557cdea74681364f7356a6d70e537))

## [1.5.1](https://github.com/iumalabs/clipfeed/compare/v1.5.0...v1.5.1) (2026-12-14)


### Bug Fixes

* **deploy:** disable production Worker preview URLs ([2d9e346](https://github.com/iumalabs/clipfeed/commit/2d9e346f833ccdc4a7a8eb8a7474f916b49e06b2))
* **deploy:** disable production Worker preview URLs ([436ac4c](https://github.com/iumalabs/clipfeed/commit/436ac4ca7a2519ae12ddc1f93cfa0232e034f2d4))

## [1.5.0](https://github.com/iumalabs/clipfeed/compare/v1.4.0...v1.5.0) (2026-12-14)


### Features

* **web:** add article action tooltips ([0855749](https://github.com/iumalabs/clipfeed/commit/0855749af061dfa88e884a77fe62c9ae797d5b39))
* **web:** add article action tooltips ([078f211](https://github.com/iumalabs/clipfeed/commit/078f211fed4b07a1a19c7eac4d2ee3093d174fab))


### Bug Fixes

* **ranking:** refill short article selections ([7aec49d](https://github.com/iumalabs/clipfeed/commit/7aec49db2179021f3c9867b0606d96487470cd89))
* **ranking:** refill short article selections ([88de032](https://github.com/iumalabs/clipfeed/commit/88de03205ac44e517c118858eec09b316f8e03d5))
* **web:** handle Escape as soon as a tooltip opens ([f4a25a2](https://github.com/iumalabs/clipfeed/commit/f4a25a21b3aed46431b86ef011dd9cf584217f17))

## [1.4.0](https://github.com/iumalabs/clipfeed/compare/v1.3.0...v1.4.0) (2026-12-14)


### Features

* **ranking:** add private article feedback ([5deed5e](https://github.com/iumalabs/clipfeed/commit/5deed5e1e1ee7b2e03cd0d2d68263e1a5bd17307))
* **ranking:** add private article feedback ([932d246](https://github.com/iumalabs/clipfeed/commit/932d2467392547b11780e5fdc4a555fdf2f61dba))

## [1.3.0](https://github.com/iumalabs/clipfeed/compare/v1.2.1...v1.3.0) (2026-12-13)


### Features

* **ai:** roll out Luna and Unified Billing ([7539816](https://github.com/iumalabs/clipfeed/commit/7539816a5f496caee5684ba2cc2aa9d53e2c25d4))
* **ai:** roll out Luna and Unified Billing ([c4265ff](https://github.com/iumalabs/clipfeed/commit/c4265ff87350dc59ffc83198aaf4eea0f09a5794))
* **ai:** use Clef Flash for faithfulness checks ([9253b6c](https://github.com/iumalabs/clipfeed/commit/9253b6cba864cb0927fd985ac62320a1469221b1))
* **ai:** use Clef Flash for faithfulness checks ([60226ad](https://github.com/iumalabs/clipfeed/commit/60226adc834eedec9e58ab742c326dea95e48eea))
* **eval:** add Clef faithfulness report ([c05db1a](https://github.com/iumalabs/clipfeed/commit/c05db1ae3026379f3c496e889b6f7849fa291bf9))
* **eval:** add Clef faithfulness report ([b4526f9](https://github.com/iumalabs/clipfeed/commit/b4526f9833716e4e737d4962517e793269dad156))
* **eval:** add faithfulness shadow replay ([06eb23b](https://github.com/iumalabs/clipfeed/commit/06eb23b3d9acaced1c303669569b7314618a55d9))
* **eval:** compare Clef with article ranker ([d03d2c5](https://github.com/iumalabs/clipfeed/commit/d03d2c5ccc82063b691cdb60a7e1385b48458fd9))
* **eval:** complete the summary model pilot ([35f0f3c](https://github.com/iumalabs/clipfeed/commit/35f0f3cc0cd75eccfa6ffdad15a743229587fa92))
* **eval:** complete the summary model pilot ([083b8be](https://github.com/iumalabs/clipfeed/commit/083b8bed30515c6d49313d4d938f3d28a42b57c9))
* **eval:** replay Luna on recent D1 articles ([76261ed](https://github.com/iumalabs/clipfeed/commit/76261edf5a4334549602ebf54113a6cc45602584))
* **eval:** replay Luna on recent D1 articles ([820feb8](https://github.com/iumalabs/clipfeed/commit/820feb8d25892337b8df95aa7eedb4dc4e2d6fe5))
* **ranking:** configure ranker models independently ([7cb5090](https://github.com/iumalabs/clipfeed/commit/7cb5090aa9aa0203d5fdfe698ddd8ea90442989b))
* **ranking:** configure ranker models independently ([4720420](https://github.com/iumalabs/clipfeed/commit/4720420aeaa701393852dc54954ddd49f26ef97a))
* **summaries:** add an opt-in Luna canary with Haiku fallback ([e32c472](https://github.com/iumalabs/clipfeed/commit/e32c472c60958e18f48be95cae39224d8b6e794d))
* **summaries:** add opt-in Luna canary with Haiku fallback ([56c96e1](https://github.com/iumalabs/clipfeed/commit/56c96e1ce8c9f450ba2c0b17419e3b5b61adc422))
* **summaries:** enable a time-limited Luna canary ([311e621](https://github.com/iumalabs/clipfeed/commit/311e6216d73de86041d00f5b65bf971ec2e61eb3))
* **summaries:** enable a time-limited Luna canary ([6e86627](https://github.com/iumalabs/clipfeed/commit/6e86627cf7fde6dc8e84985f419aa5789ad6afcc))


### Bug Fixes

* **ai:** constrain Scout to the English response schema ([2e64d41](https://github.com/iumalabs/clipfeed/commit/2e64d411bebbd003abb7ef5363a3eb847b696480))
* **ai:** use Luna and Scout for all summaries ([a0355fe](https://github.com/iumalabs/clipfeed/commit/a0355fedc19d083b215a386c5fc74914175928f1))
* **ai:** use Luna and Scout for all summaries ([ff5f88f](https://github.com/iumalabs/clipfeed/commit/ff5f88f7d466e457f7b59515480106f169b29ad7))
* **eval:** align stored faithfulness claims in shadow replay ([14510e2](https://github.com/iumalabs/clipfeed/commit/14510e262771af2d7ef55cb2d00620bb3feaa058))
* **eval:** align stored faithfulness claims in shadow replay ([5d6da64](https://github.com/iumalabs/clipfeed/commit/5d6da6476cc59d56dbb82254059e50050fd1f437))
* **eval:** disable adaptive thinking for the Haiku ranker ([b75fba8](https://github.com/iumalabs/clipfeed/commit/b75fba879b15386036b3f96322402a968c3fca05)), closes [#116](https://github.com/iumalabs/clipfeed/issues/116)
* **eval:** make ranker comparisons reviewable ([28014bb](https://github.com/iumalabs/clipfeed/commit/28014bb3db649a44dac09f9a3b5161d7480b6421))
* **eval:** make ranker comparisons reviewable ([8460e68](https://github.com/iumalabs/clipfeed/commit/8460e68f9a566c3596c3b934c61ae0da0ebb2dcf)), closes [#116](https://github.com/iumalabs/clipfeed/issues/116)

## [1.2.1](https://github.com/iumalabs/clipfeed/compare/v1.2.0...v1.2.1) (2026-08-14)


### Bug Fixes

* resolve open CodeQL security-scanning alerts ([b169fe3](https://github.com/iumalabs/clipfeed/commit/b169fe3c41b9f776746f655ec98569f1edd23ba6))
* resolve open CodeQL security-scanning alerts ([9f6a3b6](https://github.com/iumalabs/clipfeed/commit/9f6a3b68a89850a785dd964f8e63056d5089b846))

## [1.2.0](https://github.com/iumalabs/clipfeed/compare/v1.1.0...v1.2.0) (2026-08-14)


### Features

* drip Telegram every 30min and run the scraping agent twice a day ([891c070](https://github.com/iumalabs/clipfeed/commit/891c07068dbb77d3eb95311fd29ca33f5c5695a1))
* drip Telegram every 30min and run the scraping agent twice a day ([660f8ef](https://github.com/iumalabs/clipfeed/commit/660f8ef5a1dacb376076881091ffe25bcdd6be5c))
* filter shopping buying-guide/product-roundup articles ([f5e9e92](https://github.com/iumalabs/clipfeed/commit/f5e9e9201cf40b47236263440671722b56fc67ce))
* filter shopping buying-guide/product-roundup articles ([e7c907f](https://github.com/iumalabs/clipfeed/commit/e7c907ff2d3f83c0acd0745b6fb7667e7e751253))

## [1.1.0](https://github.com/iumalabs/clipfeed/compare/v1.0.0...v1.1.0) (2026-08-12)


### Features

* add a RELAXED validation tier for workers-ai summaries ([8e8bf98](https://github.com/iumalabs/clipfeed/commit/8e8bf9855470776520c75b5783af432d622b762e))
* add Access auth middleware, applied to all routes except /api/health ([e4e81d8](https://github.com/iumalabs/clipfeed/commit/e4e81d8dcc59a1a5abe457bf24accd92b8b14c12))
* add AGENT_DAILY_PICKS config, widen INTEREST_TOPICS default ([38896cf](https://github.com/iumalabs/clipfeed/commit/38896cfd2604372d4f461c526a179acfee0db50f))
* add article delete-on-failed and re-summarize actions ([b4f23aa](https://github.com/iumalabs/clipfeed/commit/b4f23aacc54854db3ce08b661ba27616d672bd2e))
* add body paragraphs to article summaries for richer digests ([a24c010](https://github.com/iumalabs/clipfeed/commit/a24c010322cb14d7243103b60f64e47acb0c7cd7))
* add Chrome extension (Manifest V3) for one-click article capture ([03a8c39](https://github.com/iumalabs/clipfeed/commit/03a8c39d2a53030c883aa067b996cdb28aa443dc))
* add Cloudflare Turnstile bot protection for mutating endpoints ([bf1d1e1](https://github.com/iumalabs/clipfeed/commit/bf1d1e1bff4dd0906b43434fcaf91bc37bcc928f))
* add daily scraping agent (top-5 picks against owner interests) ([e4e4d38](https://github.com/iumalabs/clipfeed/commit/e4e4d382079c93019a0a7ddb71fba6019ff0e5f1))
* add daily scraping agent (top-5 picks against owner interests) ([af62dc7](https://github.com/iumalabs/clipfeed/commit/af62dc7b48052d716bec6fb691b71552b7ad2f1e))
* add deno task setup for fork bootstrapping ([416b9b0](https://github.com/iumalabs/clipfeed/commit/416b9b02ca72094ed40024e63a4899e4d61805c3))
* add dismissible filter chips and a full-reset "all" pill to the feed ([d3bd645](https://github.com/iumalabs/clipfeed/commit/d3bd64513277596054547990539d836e71835252))
* add GET /api/admin/health-report for self-healing visibility ([5fb8c7a](https://github.com/iumalabs/clipfeed/commit/5fb8c7a817672ab762a662d0772234a64c9f6379))
* add hardware/Linux sources, raise candidate pool cap to 160 ([03ac8ea](https://github.com/iumalabs/clipfeed/commit/03ac8eadc13b829f3332bd2d3f183c1d732db908))
* add hourly self-healing job and a learned thin-host blocklist ([df476dd](https://github.com/iumalabs/clipfeed/commit/df476ddb8abba0d406ea86cb643071c7e235678d))
* add i18n keys for feed date-section labels ([7019415](https://github.com/iumalabs/clipfeed/commit/701941577fe467f7ac5fc70ce25b29b3e8325f28))
* add Telegram bot for article capture and a morning digest ([2c573c0](https://github.com/iumalabs/clipfeed/commit/2c573c0e23900d3ab73f87eec0f5c5b032f93fd1))
* add Workers AI binding config ([0a8ba05](https://github.com/iumalabs/clipfeed/commit/0a8ba05af320c0f1694b662060beb65ca1d13138))
* **agent:** drop robots.txt-disallowed candidates before ranking ([7503ea9](https://github.com/iumalabs/clipfeed/commit/7503ea9a1b5805b9650efaf270b314297e27cf01))
* AI Gateway support, fork setup script, first deploy, CI (M1.5) ([ea4cec0](https://github.com/iumalabs/clipfeed/commit/ea4cec03e6c5df793becae6fd32b250164877d76))
* **api,telegram:** robots.txt gate on manual/Telegram adds, /bot page, image removal ([7e30c06](https://github.com/iumalabs/clipfeed/commit/7e30c06bfd36a4cc2931f02637bd5d89dcce93fa))
* **api:** 'content' failure class with informed retries for summary validation ([beec64e](https://github.com/iumalabs/clipfeed/commit/beec64e65232392c71980b4130d850c87b25f650))
* **api:** add faithfulness judge core module ([12ba666](https://github.com/iumalabs/clipfeed/commit/12ba666f1c84164e00e15ae93b175ddf5b72b92e))
* **api:** add GET /api/articles/counts + admin variant for section counts ([bb5ad93](https://github.com/iumalabs/clipfeed/commit/bb5ad937e81f46c3d53f11d8165866c708096f3e))
* **api:** add reverify endpoint + health-report faithfulness breakdown ([0e081fb](https://github.com/iumalabs/clipfeed/commit/0e081fb1b45fc2313f7bd28c9eb2cac6a520ef2f))
* **api:** auto-archive agent-picked articles that exhaust the content heal cap ([25c7cc1](https://github.com/iumalabs/clipfeed/commit/25c7cc123e560949733419f0dff9356e2f690621))
* **api:** curated variety — topic quotas, priority sources, blocklist, auto-learned blocks ([ed94998](https://github.com/iumalabs/clipfeed/commit/ed949980a046ac70d1a5aaa7fbd3ed35e479acc8))
* **api:** curated variety — topic quotas, priority sources, blocklist, auto-learned blocks ([463f158](https://github.com/iumalabs/clipfeed/commit/463f158eb0f6f60126f10e6cfe201f957da8cea0))
* **api:** embeddings infrastructure + core module (Task 27) ([7d1262c](https://github.com/iumalabs/clipfeed/commit/7d1262c9c30bb7b396eb0ec3553c75f86429f119))
* **api:** filter semantic search results by minimum cosine score ([ab4f547](https://github.com/iumalabs/clipfeed/commit/ab4f547cb0e32326707aee18afec1383d8440ca7))
* **api:** generalize pre-summarization content filter, add ad/deal detector ([fc03a9a](https://github.com/iumalabs/clipfeed/commit/fc03a9a654e148a5fe0941133fb2bd1bdfc7fcc8))
* **api:** generalize the pre-summarization content filter, add an ad/deal detector ([a32061e](https://github.com/iumalabs/clipfeed/commit/a32061e917c5c9170357035339ce5ba51fec66d3))
* **api:** multi-layer pre-scrape dedup in the scraper agent's pool stage ([d95b5fd](https://github.com/iumalabs/clipfeed/commit/d95b5fd0c0f952cf771c069942fb2c5c2a4e87ef))
* **api:** per-article Open Graph route (GET /a/:id) ([32c9008](https://github.com/iumalabs/clipfeed/commit/32c90086c1dfe320fa037f99ad249eceb2a155fb))
* **api:** persist faithfulness verdict alongside markArticleReady ([091ff15](https://github.com/iumalabs/clipfeed/commit/091ff1523be14e1cc1829715cbf019df30790c9d))
* **api:** populate published_at from RSS and page metadata ([643e6dd](https://github.com/iumalabs/clipfeed/commit/643e6dd30fe0bb48fe1e3c9505f3415bab49f562))
* **api:** populate published_at from RSS and page metadata ([d2b6807](https://github.com/iumalabs/clipfeed/commit/d2b6807b350cc23ef5b2e7ee49ea66894afa7247))
* **api:** post manually-added articles to Telegram immediately ([70e2731](https://github.com/iumalabs/clipfeed/commit/70e2731f7e0d4bcddbebaed27ae74780f1d7bdaa))
* **api:** post manually-added articles to Telegram immediately ([9f171ab](https://github.com/iumalabs/clipfeed/commit/9f171ab2079024eaedf903540e1a831acbba51d9))
* **api:** semantic dedup layer in the scraper agent pool (Task 27) ([44125eb](https://github.com/iumalabs/clipfeed/commit/44125eb3c05d5a760e97bd422d66f50f6022c259))
* **api:** semantic search + embeddings backfill endpoints (Task 27) ([47808ca](https://github.com/iumalabs/clipfeed/commit/47808cadd26bceed09b2c2fb610b5953ad1e8549))
* **api:** similar-title 409 for manual/extension adds; expose agent schedule ([dd3fe83](https://github.com/iumalabs/clipfeed/commit/dd3fe83b21fdb2b9624b126080f2c75952e875c7))
* **api:** wire embed stage into the pipeline (Task 27) ([206dfbc](https://github.com/iumalabs/clipfeed/commit/206dfbce1169a840430ca8ecd2c5cfcd111e85b9))
* **api:** wire faithfulness check into the article pipeline ([c9c7081](https://github.com/iumalabs/clipfeed/commit/c9c70815f9abfa19728c7f71b8388aa736ae9a24))
* attach custom subdomain, disable workers_dev route ([c35987c](https://github.com/iumalabs/clipfeed/commit/c35987ca612fa0401c2008eaba795034703a8c4c))
* broaden agent sources (hardware + Linux), top-10 picks, diversity-aware ranking ([fafae41](https://github.com/iumalabs/clipfeed/commit/fafae41ba221fca1738a25cb1d867ff068e20f69))
* Chrome extension (Manifest V3) for one-click article capture ([e52bfa1](https://github.com/iumalabs/clipfeed/commit/e52bfa1d3a6cb499cbdac7589bd357ceaa5627e5))
* classify article failures and persist healing state ([2246d82](https://github.com/iumalabs/clipfeed/commit/2246d82c7aad98e88b66758f204d19e22a74c1db))
* Cloudflare Access protection for the Worker ([a65e8a7](https://github.com/iumalabs/clipfeed/commit/a65e8a70f785bc6d40e89673947d287c66c5722d))
* Cloudflare Turnstile bot protection for mutating endpoints ([b96e581](https://github.com/iumalabs/clipfeed/commit/b96e5814c3f2c23055a33b4fe7ce55e541ce773c))
* commit real resource ids + continuous deployment via GitHub Actions ([ecbab00](https://github.com/iumalabs/clipfeed/commit/ecbab007edf68b78a39a90397933cf537403637d))
* consolidate feed polling into one poll, wave-scope batch indicator ([73b620b](https://github.com/iumalabs/clipfeed/commit/73b620b164f520b8b5179b6a60c31b412bed2cea))
* core article pipeline (M1) + security ([c17a58d](https://github.com/iumalabs/clipfeed/commit/c17a58d42641360929953d584a77627e098c7664))
* daily-limit UX and cost-guard/health-report visibility ([ed870c5](https://github.com/iumalabs/clipfeed/commit/ed870c5da68cb34b99b44769a7bc33b2ba42bc82))
* date-bucketing, section-state, and pagination pure logic ([ade5bca](https://github.com/iumalabs/clipfeed/commit/ade5bcaf5c59c147030765d27f3d2fa2c9d0c561))
* date-grouped feed with lazy Earlier pagination and scroll-to-title ([a215890](https://github.com/iumalabs/clipfeed/commit/a2158906c98c27992d25d241b88d28a3b7058f47))
* date-grouped feed, lazy Earlier pagination, scroll-to-title ([8b6abe8](https://github.com/iumalabs/clipfeed/commit/8b6abe82eae0e157a1796eec02eaf610aebdd26f))
* derive summary length from an owner-tunable target ([f35f94f](https://github.com/iumalabs/clipfeed/commit/f35f94ffd692866a382584bfea21a92b164b65d0))
* **dev:** auto-activate git hooks via deno task dev/setup ([8063127](https://github.com/iumalabs/clipfeed/commit/8063127ea0b424ebad42f955af59bda67b170363))
* **dev:** auto-activate git hooks via deno task dev/setup ([886d532](https://github.com/iumalabs/clipfeed/commit/886d5320848f104aeb6acc14f70f4e6504b09155))
* diversity-aware ranking with post-parse per-source cap enforcement ([ccc1f8e](https://github.com/iumalabs/clipfeed/commit/ccc1f8e5217cf3fc0e9ec5361fd1c47aaed77158))
* embeddings — semantic dedup + semantic search (Task 27) ([6973b76](https://github.com/iumalabs/clipfeed/commit/6973b76a1787ecffe29ec3f3f6dab3993b3f1a7a))
* extend pending-card polling to 6 minutes with a manual check-now fallback ([6053ea4](https://github.com/iumalabs/clipfeed/commit/6053ea489f448aa14775d4af9d9e54b7fcfadf50))
* **extension:** package for Chrome Web Store submission ([669e0b3](https://github.com/iumalabs/clipfeed/commit/669e0b3502a205c3a8fbe9b98a59edf4173676b8))
* **extension:** package for Chrome Web Store submission ([9fe6ff2](https://github.com/iumalabs/clipfeed/commit/9fe6ff2f9cb0c407f0ab52b7a3fbe43878a926cc))
* faithfulness check (Llama judges Haiku summaries against source) ([ff7ac68](https://github.com/iumalabs/clipfeed/commit/ff7ac680aa176cda20706c8f1c94f091cd6d0ddb))
* **faithfulness:** enforce single-attempt remediation on fail verdicts ([63af3b6](https://github.com/iumalabs/clipfeed/commit/63af3b62c128159e89c313cbfd24c0dec2d1e273))
* GitHub icon link in header + fix hardcoded footer repo URL ([11e7c21](https://github.com/iumalabs/clipfeed/commit/11e7c21e18381dd21505cbf55ec5953d15394521))
* **images:** add og:image:width/height from parsed header bytes ([2695899](https://github.com/iumalabs/clipfeed/commit/2695899a83183af98979c38cc27bd1f80781862b))
* implement core article pipeline with SSRF guard and cost limits ([608fd59](https://github.com/iumalabs/clipfeed/commit/608fd59ad8c4b734af41906f2b2eb8a30601481a))
* implement the ClipFeed SPA (M2) ([0d519da](https://github.com/iumalabs/clipfeed/commit/0d519da43f2d97e8051d6de71c570f86f0b787a1))
* implement Workers AI provider mode in summarize.ts ([1ec3240](https://github.com/iumalabs/clipfeed/commit/1ec324091753b64864914d7313d9c1baa6bbcdb5))
* move pipeline execution from waitUntil to Cloudflare Queues ([69c1de7](https://github.com/iumalabs/clipfeed/commit/69c1de706e87c48009423aaa7f2ffc876ef9d463))
* move to clipfeed.maksimyugai.com, workers_dev off, summary target 800 ([ae20218](https://github.com/iumalabs/clipfeed/commit/ae202180d271049f3eed421c48c94eb7969fa35a))
* OpenAPI 3.1 spec + self-hosted Swagger UI docs ([e2aec69](https://github.com/iumalabs/clipfeed/commit/e2aec69b7e982a3687ed79c243064c9189c51e48))
* OpenAPI 3.1 spec + self-hosted Swagger UI docs ([9db8b83](https://github.com/iumalabs/clipfeed/commit/9db8b83fb437007d3a8ba48b906ba356383ae175))
* pending UX — agent-batch indicator + owner-add skeleton ([1b3ad52](https://github.com/iumalabs/clipfeed/commit/1b3ad52d38ae454a2b51361695e5f8ba9ea12505))
* **pipeline:** add robots.txt parser, KV-cached checker, and fetch guard ([fb2bbea](https://github.com/iumalabs/clipfeed/commit/fb2bbea2fbed602255d656230f4840a9e8490d09))
* public-read / owner-write auth model ([bb80da6](https://github.com/iumalabs/clipfeed/commit/bb80da6622b9cf61c587631413b741f1dfee9f9f))
* publish only today's articles with a daily post cap ([cc2eabe](https://github.com/iumalabs/clipfeed/commit/cc2eabe4c662438be3275f6300d132f2646fc1cc))
* rebalance type scale for Ubuntu/Lora typography ([040e8be](https://github.com/iumalabs/clipfeed/commit/040e8beb0bda12cfc82ce94a87a20d96ffe9530f))
* render summary body paragraphs and a Ukraine flag in the SPA ([9248e5b](https://github.com/iumalabs/clipfeed/commit/9248e5b0a6b325c8bac0dea135a22b4a2a63ac6c))
* rescue-retry the summary-validation backlog; normalize tags on persist ([3260ae6](https://github.com/iumalabs/clipfeed/commit/3260ae6f5b4afd074842def48c08b557fdb8711c))
* rich summaries (body paragraphs), empty-error fix, Ukraine flag ([a5e3835](https://github.com/iumalabs/clipfeed/commit/a5e3835c55306de92fe54ac563dcb3a3565b9158))
* route Anthropic calls through Cloudflare AI Gateway ([4ecd9ae](https://github.com/iumalabs/clipfeed/commit/4ecd9aec2f5fa89788e84a5fe7bf12389367294d))
* run the article pipeline via Cloudflare Queues instead of ctx.waitUntil ([6ad344f](https://github.com/iumalabs/clipfeed/commit/6ad344fd6dea1650b472ff446807dcba7463b7f2))
* Russian-first summaries, truncation diagnostics, article images ([47ea87c](https://github.com/iumalabs/clipfeed/commit/47ea87c2e60dedd6e3e5ca174032b9875aff7406))
* scaffold ClipFeed project skeleton (M0) ([5561636](https://github.com/iumalabs/clipfeed/commit/5561636ddf11e6e5c912cc86dbd10e0a47261382))
* scripts/setup.ts provisions the Vectorize index (Task 27) ([4695784](https://github.com/iumalabs/clipfeed/commit/4695784894b63d13eef80c33a98b3f578b35818a))
* **search:** stem Russian query terms for keyword search ([a71b5f6](https://github.com/iumalabs/clipfeed/commit/a71b5f66126f7c156bfb7d3d12faf460f7c00c04))
* select Workers AI as the zero-config default provider ([5e82bfe](https://github.com/iumalabs/clipfeed/commit/5e82bfeba80019b0b0fb47bc935fafe5ae8da325))
* self-healing failures (classification, auto-retry, auto-cleanup, learned blocklist) ([68bfd66](https://github.com/iumalabs/clipfeed/commit/68bfd669c83adb07997945e4c7c06e76deb6c857))
* self-host Ubuntu/Lora fonts (latin+cyrillic subset) ([619a8fe](https://github.com/iumalabs/clipfeed/commit/619a8fe455cba8c0da9776f4a6defb9720705339))
* **setup:** remind about REPO_URL/PUBLIC_BASE_URL after provisioning ([a0250a0](https://github.com/iumalabs/clipfeed/commit/a0250a0295b93a4e7b05c7c1bf708d9bdb05ba58))
* **shared:** add faithfulness types + migration 0004 ([9bd562f](https://github.com/iumalabs/clipfeed/commit/9bd562f5f793ecab2b270583498965741ad81b3e))
* SPA frontend (M2) ([cfb20c6](https://github.com/iumalabs/clipfeed/commit/cfb20c6e225b65814da730c83a17d4c3fc6a2502))
* story-level dedup in ranking — catch same-story picks across sources ([efb7dce](https://github.com/iumalabs/clipfeed/commit/efb7dcec6c31a1995e9304f6959dd32632ddb311))
* switch to public-read / owner-write auth model ([eb86c92](https://github.com/iumalabs/clipfeed/commit/eb86c92af79445afd138c6d69e20e838f9494884))
* Telegram bot for article capture and a morning digest ([fd72bb0](https://github.com/iumalabs/clipfeed/commit/fd72bb0bc93ae0d4475aaad0c9f80c18d6c21e85))
* Telegram drip publishing + deep links + filtered-view countdown fix ([15a2bcf](https://github.com/iumalabs/clipfeed/commit/15a2bcfc3f6f022691c89939ea744b8dc25cf4a2))
* **telegram:** add buildPublishCaption for the sendPhoto path ([17d30f1](https://github.com/iumalabs/clipfeed/commit/17d30f1ca512e0bb329b414382af1e1bef080d2b))
* **telegram:** add sendPhoto multipart transport, log Bot API errors ([60c7beb](https://github.com/iumalabs/clipfeed/commit/60c7beb3b4b702b3dec41e4633fb052c6dc66daf))
* **telegram:** drip posts link to ClipFeed only, single link ([c616804](https://github.com/iumalabs/clipfeed/commit/c6168042684c0a6b9aab24d3b73f01b34bba2ba6))
* **telegram:** hourly drip publishing to replace morning digest ([c7f3ceb](https://github.com/iumalabs/clipfeed/commit/c7f3ceb3f7dd9a620a5b9e0cebf837e4d2b71ada))
* **telegram:** raise PUBLISH_MAX_PER_DAY to 20, exempt manual publishes from the cap ([3d4d8b0](https://github.com/iumalabs/clipfeed/commit/3d4d8b05ffe9abdd6aeb47f780a4c74288849e61))
* **telegram:** raise PUBLISH_MAX_PER_DAY to 20, exempt manual publishes from the cap ([8bc6da3](https://github.com/iumalabs/clipfeed/commit/8bc6da308e3e9c0975fd0a0dd62121bef9aa1c79))
* two-tier summary validation (Claude STRICT, Llama RELAXED) + polling UX ([66ee5d4](https://github.com/iumalabs/clipfeed/commit/66ee5d4204a501c5fc641e33a884b64cb95cd204))
* typography refresh — Lora headings, Ubuntu body, rebalanced scale ([760b938](https://github.com/iumalabs/clipfeed/commit/760b9380985fa61e2ac2a9bafd4f44cdce2998ef))
* verify Cloudflare Access JWTs via WebCrypto ([6bb096f](https://github.com/iumalabs/clipfeed/commit/6bb096fa724955186f2411214fae526f16fd94c6))
* **web,api:** Subscribe on Telegram banner in sidebar and filter sheet ([0382b97](https://github.com/iumalabs/clipfeed/commit/0382b97b3562a0e17855da29751c72546f22439e))
* **web,api:** Subscribe on Telegram banner in sidebar and filter sheet ([69e4c82](https://github.com/iumalabs/clipfeed/commit/69e4c823cec204a454e62dd0f831cbc042ef52ee))
* **web:** accept /a/:id path deep links, keep legacy hash working ([6dac5da](https://github.com/iumalabs/clipfeed/commit/6dac5da7c52fa55a5c95ef4f694b451a602cd669))
* **web:** agent-batch summary indicator + owner-add skeleton card ([ba89bb2](https://github.com/iumalabs/clipfeed/commit/ba89bb225b4ec1b6909439ea2ff846480f7098a3))
* **web:** app version in footer + cap sidebar tag/source lists ([9e56a99](https://github.com/iumalabs/clipfeed/commit/9e56a996d63d4a608c76bd30a66b37c1a1a072b1))
* **web:** auto-retry empty keyword search in semantic mode ([da2c1ff](https://github.com/iumalabs/clipfeed/commit/da2c1ff47e34668c58adfd57d0fa4472367c1220))
* **web:** cap the desktop sidebar's tag/source lists like the mobile sheet ([88aa1a5](https://github.com/iumalabs/clipfeed/commit/88aa1a5333898758b0534b90fcca8ee260ba7549))
* **web:** deep link to a single article card ([08b4659](https://github.com/iumalabs/clipfeed/commit/08b46597b85ae2693fc1e07f528ce562490d7dbe))
* **web:** dependency-free Tooltip component ([a1b3c8a](https://github.com/iumalabs/clipfeed/commit/a1b3c8a5e726d91cc79013ab11bf88257996d3cd))
* **web:** empty-Today countdown card + force-open Yesterday ([54cf02d](https://github.com/iumalabs/clipfeed/commit/54cf02de28c770ef8cd3acd738da04cbd57e7a67))
* **web:** floating "back to top" button for long feeds ([eff7463](https://github.com/iumalabs/clipfeed/commit/eff7463fc4e23627bfafc0715845552243d53254))
* **web:** GitHub icon link in header, consolidated with footer license link ([9fe8e13](https://github.com/iumalabs/clipfeed/commit/9fe8e1372d03cc2addbd17be41e22b7fbec875d3))
* **web:** hide faithfulness badge from visitors ([e28840c](https://github.com/iumalabs/clipfeed/commit/e28840ca0cd711b8c13604b318d9f23d00057087))
* **web:** i18n key for the key-takeaways heading ([2718858](https://github.com/iumalabs/clipfeed/commit/2718858a23d1769520b7b495583d9ffd39e90129))
* **web:** mobile filters bottom sheet, remove stacked sidebar wall ([d095f0b](https://github.com/iumalabs/clipfeed/commit/d095f0b6738fe29504cdb62355361ae13b1568c6))
* **web:** mobile filters bottom sheet, remove stacked sidebar wall ([7dac177](https://github.com/iumalabs/clipfeed/commit/7dac177e55b3a8fb52571ea0027aba05d89b82a3))
* **web:** pure logic for the agent-batch indicator and reduced-motion ([de24307](https://github.com/iumalabs/clipfeed/commit/de24307999ebb946911583ab0bd35284fa530f62))
* **web:** relevance-ordered semantic results, sticky header, and nav fixes ([18b8d78](https://github.com/iumalabs/clipfeed/commit/18b8d78242dff34f35a98de250ca483eb717e04e))
* **web:** resolve flagged faithfulness claims to actual text, hint at fix ([71d6e8e](https://github.com/iumalabs/clipfeed/commit/71d6e8ea9bdd3144e57f71a4f547d36fa7b459c6))
* **web:** search mode toggle — keyword vs. semantic (Task 27) ([03a6529](https://github.com/iumalabs/clipfeed/commit/03a6529e61789af0a46b48524e43edebdede9af7))
* **web:** show a faithfulness badge on weak/fail articles ([9b5ee44](https://github.com/iumalabs/clipfeed/commit/9b5ee44ab74f4a0517494e33cd56a73756ab6d1c))
* **web:** show the app version in the footer ([16cf8cc](https://github.com/iumalabs/clipfeed/commit/16cf8cc8b1f0082a849346da8f899e2e27736087))
* **web:** show what was actually flagged, not just a count ([5ca9aad](https://github.com/iumalabs/clipfeed/commit/5ca9aad90581dc9c7d9196a5c8bc2f345dec8455))
* **web:** Telegram icon in header and link in footer ([a2dd809](https://github.com/iumalabs/clipfeed/commit/a2dd80949cab521624f5f05223fbe93de7fb794f))
* **web:** Telegram icon in header and link in footer ([56949c1](https://github.com/iumalabs/clipfeed/commit/56949c1c27c736fa73aecdb1c63a608cab337665))
* **web:** widen reading column, paragraph rhythm, key-takeaways block ([a1160bd](https://github.com/iumalabs/clipfeed/commit/a1160bdf22fcff36e797912023001936b379182c))
* **web:** wire tooltips into the faithfulness badges ([bb3b28e](https://github.com/iumalabs/clipfeed/commit/bb3b28e3eb9d48941e8817dc55cb96c94d9aebc1))
* widen reading column, paragraph rhythm, key-takeaways bullets ([533e2d4](https://github.com/iumalabs/clipfeed/commit/533e2d4569e019662ce723dff52bcaeb04a64a65))
* Workers AI provider mode (free default) ([5774099](https://github.com/iumalabs/clipfeed/commit/577409935491b02b1531167417fa214443e2a4e3))


### Bug Fixes

* add a clipfeed-dlq dead-letter queue to close the never-processed-message gap ([56e6585](https://github.com/iumalabs/clipfeed/commit/56e6585f015e98f813a17a0e3661b7445806dc32))
* **api,web:** reveal the existing article on a duplicate add instead of erroring ([32f55c0](https://github.com/iumalabs/clipfeed/commit/32f55c0384ffa9fc02eabf969054364a67c4734d))
* **api,web:** reveal the existing article on a duplicate add instead of erroring ([3874454](https://github.com/iumalabs/clipfeed/commit/387445439267571c478d632e32ea7c20cdeefddd))
* **api,web:** serve true all-time tag/source counts, raise agent daily picks to 20 ([7e93902](https://github.com/iumalabs/clipfeed/commit/7e93902aeb23e3c6e373215c0b9becf7fdaec5c3))
* **api:** filter non-article pages before summarization, not after ([0ffa53b](https://github.com/iumalabs/clipfeed/commit/0ffa53b701b5b13256de0a8d85e1ab252c2ea005))
* **api:** filter non-article pages before summarization, not after ([c9c8bcf](https://github.com/iumalabs/clipfeed/commit/c9c8bcf62f98ef13e29934ac032f33915de56522))
* **api:** GET /api/articles was missing faithfulness_verdict, embedded_at, telegram_published_at ([d5e3aee](https://github.com/iumalabs/clipfeed/commit/d5e3aeed4845295937c0d092f2773ad3bb10670f))
* **api:** keyword search 500s on multi-word queries ([d22be8e](https://github.com/iumalabs/clipfeed/commit/d22be8e87edfa32547302affa8be723b934dd3f9))
* **api:** promote insufficient-text floor to a configurable MIN_EXTRACTED_CHARS ([4c477cb](https://github.com/iumalabs/clipfeed/commit/4c477cba1ba1da254efa12d9c92c3412fc19605e))
* **api:** promote insufficient-text floor to a configurable MIN_EXTRACTED_CHARS ([e3aa74e](https://github.com/iumalabs/clipfeed/commit/e3aa74e0a64bdb96dee944d7288cd3ba671734fe))
* **api:** repair duplicate bullets deterministically instead of failing validation ([9c59718](https://github.com/iumalabs/clipfeed/commit/9c59718b1ab4e7df3a5d3ba965d22de99c8ca0d0))
* **api:** restore pre-cap script stripping broken by CodeQL auto-fix on [#78](https://github.com/iumalabs/clipfeed/issues/78) ([943ec04](https://github.com/iumalabs/clipfeed/commit/943ec0414bb6692ed9f8a0d56455407c08e024f5))
* **api:** restore pre-cap script stripping without reintroducing bad-tag-filter regex ([4bf6e97](https://github.com/iumalabs/clipfeed/commit/4bf6e97d70e44214687f92d7c91a06cab4988a3f))
* **api:** strengthen bullets-vs-tldr contrast in the summary prompt ([1a35398](https://github.com/iumalabs/clipfeed/commit/1a35398cfa445becbe29c71c9b365e2aaf1e0cc5))
* **api:** strip faithfulness_verdict from public wire responses ([4573c93](https://github.com/iumalabs/clipfeed/commit/4573c93220e3215a887b5c1b78720687b70409b2))
* **api:** strip faithfulness_verdict from public wire responses ([9fb1ccc](https://github.com/iumalabs/clipfeed/commit/9fb1ccc5d155b3cdfc950287ab1c779d272eaae3))
* **api:** widen queue-wait timeout and classify it as retryable ([d19e844](https://github.com/iumalabs/clipfeed/commit/d19e8441713bfabe5a9a166ee577f46d0b944288))
* **api:** widen queue-wait timeout, classify it as retryable ([d870b9a](https://github.com/iumalabs/clipfeed/commit/d870b9a4c347731fb952f96bbe3272d19ec595fa))
* asymmetric summary validation — moderate overshoot no longer fails ([3cb18e1](https://github.com/iumalabs/clipfeed/commit/3cb18e1af03cf28ce86e271a813bae9b62ed800b))
* asymmetric validation, paywall handling, story-level dedup, burst investigation ([90ca5bd](https://github.com/iumalabs/clipfeed/commit/90ca5bddf0668d53d96f9511df49c02c239d4500))
* bullets-vs-tldr prompt fix + multi-layer pre-scrape dedup ([8017c58](https://github.com/iumalabs/clipfeed/commit/8017c58b5ab0963272765d5d3ec6eb657a7ba0c0))
* cap consumer concurrency on the jobs queue after a burst investigation ([3ffcaa0](https://github.com/iumalabs/clipfeed/commit/3ffcaa0aef5fa7af2795a17e77057a6b2c4819c3))
* configurable summary length, tag normalization, telegram-setup UX ([b5609a1](https://github.com/iumalabs/clipfeed/commit/b5609a120e52a56cddd75e7ac62796de8735ba50))
* consolidate polling, wave-scope batch indicator, split timeouts, visitor read gate, CI memory guard ([a683e44](https://github.com/iumalabs/clipfeed/commit/a683e449e02790d258371260c83352c592387b3a))
* correct KV namespace lookup in deno task setup ([c140fe5](https://github.com/iumalabs/clipfeed/commit/c140fe5c7546d52416a2913566dce687ff124b8c))
* correct SPA display of stale failed-article errors ([8094a8f](https://github.com/iumalabs/clipfeed/commit/8094a8faaa5928318537c43b8889a76bdc39eb9c))
* deterministic bullet repair + faithfulness badge tooltips (Task 34) ([e45195c](https://github.com/iumalabs/clipfeed/commit/e45195ccc78816a7170d87247d1be11baeb695dd))
* drop paywalled candidates before fetch, classify 402/403 as permanent ([d135189](https://github.com/iumalabs/clipfeed/commit/d13518924558c95f93390e1ee3db12a809a33aa9))
* **e2e:** strip remote-only ai/vectorize bindings from the e2e config ([d0c9aad](https://github.com/iumalabs/clipfeed/commit/d0c9aadd342ffb45da90646906f99df96a7cec69))
* **e2e:** update pagination spec for the Earlier header's new server-driven count ([8df62e8](https://github.com/iumalabs/clipfeed/commit/8df62e8bc24b8afc7985fd16f585c5f00ed67965))
* EN-translate gating + agent-batch indicator wording ([c7e6b1d](https://github.com/iumalabs/clipfeed/commit/c7e6b1d7418238130728cfda1ef8df5605ca6ca9))
* gate EN translate on real English content, not just en_generated_at ([5d7a79b](https://github.com/iumalabs/clipfeed/commit/5d7a79b051389a78f0c92fa1a5590b1addd23caa))
* guarantee pipeline articles always reach a terminal state ([e8b05e3](https://github.com/iumalabs/clipfeed/commit/e8b05e30379f19e3010f2cf68a19ec2ec078529f))
* guarantee pipeline articles always reach a terminal state ([e503059](https://github.com/iumalabs/clipfeed/commit/e5030590499be8e525d7a9d057b3d65bc90bcedf))
* guarantee terminal failure reasons, skip near-empty extractions, filter thin agent hosts ([ec7b4aa](https://github.com/iumalabs/clipfeed/commit/ec7b4aadce611ee28cca7ca56580413752ebc3f0))
* guard LLM calls with a timeout and overhaul summary quality ([5ceeaa0](https://github.com/iumalabs/clipfeed/commit/5ceeaa0e045a9444e111b2baa0fd4f68d512439b))
* informed retry for validation failures + retry-on-ready UX ([b0a7688](https://github.com/iumalabs/clipfeed/commit/b0a7688fd205657f4706655442f7fee062b0a626))
* lower default summary target 1200 -&gt; 800 ([401feae](https://github.com/iumalabs/clipfeed/commit/401feae4629013fff7e852f94ff4e1b9b66b5f13))
* make deriveSummarySpec's RELAXED profile genuinely more permissive ([61e6a73](https://github.com/iumalabs/clipfeed/commit/61e6a73d2e8ca4e1c439a56bf9a4a12ede4056e3))
* multi-word search 500 + Telegram posts link to ClipFeed with OG previews ([937439d](https://github.com/iumalabs/clipfeed/commit/937439d77f3c6d76b2d181068abce9fb59a8127c))
* profile-aware RELAXED derivation + secret-hygiene rule ([abe1310](https://github.com/iumalabs/clipfeed/commit/abe13104788cbdfb792bd13e4fa03af66a052497))
* public error leak, daily-limit UX, STRICT ceiling headroom ([e572342](https://github.com/iumalabs/clipfeed/commit/e5723425a5b1e5e9a60a780a7d93f26e085ce3ff))
* queue DLQ hardening + filter-reset UX ([c2d0803](https://github.com/iumalabs/clipfeed/commit/c2d08039a4ddd94e3e379f41e28c8abcadfed376))
* require complete provider config before using gateway/direct mode ([3e16db5](https://github.com/iumalabs/clipfeed/commit/3e16db5d79ab87e434334a5b9b3d1431968fe9f9))
* run-level idempotency for the daily scraping agent ([a3a5564](https://github.com/iumalabs/clipfeed/commit/a3a55649e1617e221dea856a87a629b738692e24))
* **search:** adaptive score threshold for short semantic queries ([215e9d8](https://github.com/iumalabs/clipfeed/commit/215e9d8cbb08062d94e5f89ec2739f915c73bb96))
* **section-counts:** correct 'Earlier' section count with a server-side counts endpoint ([f99f92e](https://github.com/iumalabs/clipfeed/commit/f99f92e00fda9642e2788d76756a799bcaa5beb9))
* semantic search relevance + header/nav/footer fixes ([4b2d0b4](https://github.com/iumalabs/clipfeed/commit/4b2d0b4b083d66c3519833e302445e57b206ac65))
* **shared,web:** descriptive error for sources that block automated fetches ([a6eb091](https://github.com/iumalabs/clipfeed/commit/a6eb091811c4721791ef8a6b1f6477e7a7bdc5ec))
* **shared,web:** descriptive error for sources that block automated fetches ([b1902f0](https://github.com/iumalabs/clipfeed/commit/b1902f0aa803728c6cbf81de24c67efec2cb4129))
* split stale-pending sweep into processing vs queue-wait timeouts ([697bfcd](https://github.com/iumalabs/clipfeed/commit/697bfcd5213844bb5dd0b1f279ee8b991d4d4a78))
* strict provider-mode selection (no partial configs) ([57aec04](https://github.com/iumalabs/clipfeed/commit/57aec040430a236eab035e1077d4f2426824aa78))
* strip raw error strings from the public article list endpoint ([3145105](https://github.com/iumalabs/clipfeed/commit/314510524e3c21633c706f70b6a30607779f8f6e))
* telegram-setup papercuts — 409 on getUpdates, silent webhook 404 ([85a3660](https://github.com/iumalabs/clipfeed/commit/85a3660f33bc4679955dc4e0fbb9b39cd53dbab6))
* **telegram:** diagnose crawler failure, publish via direct photo upload ([2c5f1fd](https://github.com/iumalabs/clipfeed/commit/2c5f1fdd0ee803f5bcc7b48e76fdc406da363818))
* **telegram:** omit drip post card link when PUBLIC_BASE_URL is unset ([21e01a0](https://github.com/iumalabs/clipfeed/commit/21e01a00d9906a23115e12f3cbacc61910289411))
* **telegram:** pin drip-publish link preview to the card URL ([4841411](https://github.com/iumalabs/clipfeed/commit/48414118cf897bfed36207e78f039bf2d4201467))
* **telegram:** pin drip-publish link preview to the card URL ([55c820c](https://github.com/iumalabs/clipfeed/commit/55c820c1fba16830ea7cf002a3f652bb5f29e5b3))
* **telegram:** publish via direct photo upload, bypassing the crawler ([c2d216d](https://github.com/iumalabs/clipfeed/commit/c2d216de5acc8ae8051bea529344f363c4647e16))
* true all-time tag/source counts, raise agent daily picks to 20 ([08ff72f](https://github.com/iumalabs/clipfeed/commit/08ff72fb1313e3ba57b5eb3ddc7f78c81a21cf4f))
* use exact hostname match for the anthropic fetch stub in tests ([dc9dfa3](https://github.com/iumalabs/clipfeed/commit/dc9dfa3cb026d00287e58db7cdf0e732ff6880b3))
* viewport-driven EN translate queue (Task 37 [#6](https://github.com/iumalabs/clipfeed/issues/6)) ([42bdac6](https://github.com/iumalabs/clipfeed/commit/42bdac6a6f2f1dc8ab6c32672236eca2a16f6d97))
* visitors only ever see ready articles, enforced server-side ([2651c31](https://github.com/iumalabs/clipfeed/commit/2651c3184a4f20dd64182957505c92abc7b2ba79))
* **web:** add missing image_width/image_height to optimistic-add row ([f515856](https://github.com/iumalabs/clipfeed/commit/f51585622dd13fca723b96dcabf79182e4692bd3))
* **web:** add missing image_width/image_height to optimistic-add row ([0e6e297](https://github.com/iumalabs/clipfeed/commit/0e6e2974a544442ede2d7172715c14f6e35891c4))
* **web:** add web-preview fallback for the Telegram banner's app handoff ([f009c65](https://github.com/iumalabs/clipfeed/commit/f009c657754dbc46bab3ee963c374066ccb17095))
* **web:** add web-preview fallback for the Telegram banner's app handoff ([4d18728](https://github.com/iumalabs/clipfeed/commit/4d18728497f41ce90cccb59137d56c93baa921fb))
* **web:** card shows published date; confirm sections already bucket by added_at ([a52cb82](https://github.com/iumalabs/clipfeed/commit/a52cb82b2604a320aaae915c27f2d9ab59417d77))
* **web:** card shows published date; confirm sections already bucket by added_at ([433b18e](https://github.com/iumalabs/clipfeed/commit/433b18eec27cd184f95b54016f2864e1c5a52830))
* **web:** exit deep-link view on logo click; add a custom 404 page ([951e5a4](https://github.com/iumalabs/clipfeed/commit/951e5a4ab8e5d66593ee8dfbd6aaad4dccf5f7e1))
* **web:** exit deep-link view on logo click; add a custom 404 page ([31412d8](https://github.com/iumalabs/clipfeed/commit/31412d8ca189f678cafdebd3a61db40022bc9569))
* **web:** extract testable initial-load loop, merge new arrivals in feed poll ([16d582b](https://github.com/iumalabs/clipfeed/commit/16d582b13dca45a7408c74e39461746657928911))
* **web:** extract testable initial-load loop, merge new arrivals in feed poll ([67eca9d](https://github.com/iumalabs/clipfeed/commit/67eca9df4c52967e049263d98d7ba628e1e3fc33))
* **web:** hide empty-Today countdown when a filter excludes everything ([3995240](https://github.com/iumalabs/clipfeed/commit/3995240e7a445646ec56cbbfe0f1ee92eabb7764))
* **web:** never show raw server error text; sync stale failed cards ([3e10c9d](https://github.com/iumalabs/clipfeed/commit/3e10c9d3fc96de1aa44d6149f797806e237a6df7))
* **web:** Yesterday can't stay collapsed while Today is empty ([34342c8](https://github.com/iumalabs/clipfeed/commit/34342c8c9ddff95d0911083c47e04c7a90d3a0eb))
* **web:** Yesterday collapse doesn't stick while Today is empty ([449ab13](https://github.com/iumalabs/clipfeed/commit/449ab138963a78bb929496d128feadde30bdfe04))
* widen STRICT's paragraph ceiling asymmetrically (+60%) to cover live overshoot ([879916a](https://github.com/iumalabs/clipfeed/commit/879916adf591cc4bf5c1266832b38d37cd0df7c5))
