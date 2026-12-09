#!/usr/local/bin/php
<?php

define('root_web', dirname(__DIR__)); // /var/www

if (empty($argv[1]))
	echoUsageAndExit();

try {
	$GLOBALS['dry_run'] = false;

	switch ($argv[1])
	{
		case '--update':
			update_wiki_env();
			break;

		case '--create-env':
			create_wiki_env();
			break;

		case '--status':
			status_wiki_env();
			break;

		default:
			echoUsageAndExit();
	}

} catch (\Throwable $th) {
	echo 'Exception: ',  $th->getMessage(), "\n";
	echo "Stopping build.\n\n";
	exit(1); // Important: throw an error in order to stop the build
}

exit(0); // Success.

// ================================================================= //

function create_wiki_env()
{
	echo "\nInstalling Wiki\n\n";

	disableComposerAuditBlock();

	// checkout the wiki
	$wiki = getWiki();
    checkout_project($wiki);

	allowComposerPlugins();

	linkWikiSettings('LocalSettings.php');
	linkWikiSettings('robots.txt');
	linkWikiSettings('llms.txt');

	$wiki_install_dir = getInstallDir();

	initWikiSubModules($wiki_install_dir);

	$components = getWikiComponents();
	foreach ($components as $aComponent)
	{
		if (isset($aComponent['composer']))
			addComponentToComposer($aComponent);
		else
			checkout_project($aComponent, true); // Remove existing folders in case we have our own extension
	}

	updateComposer();

	// if we are in dev environment, add the images too
	$wikiImagesDir = $wiki_install_dir . '/images';
	if (!is_dir($wikiImagesDir))
		mkdir($wikiImagesDir);

	$tempImageDir = $wikiImagesDir . '/temp';
	if (!is_dir($tempImageDir))
		mkdir($tempImageDir);

	setOwner();

	$env = getenv('ENV');
	if ($env == 'dev')
	{
		foreach ($components as $aComponent)
		{
			if (!empty($aComponent['git']) && preg_match('/:neayi/', $aComponent['git']))
				setOwner(root_web . $aComponent['dest'], '1000');
		}
	}

	echo "\n-- Wiki Done --\n\n";
}

function update_wiki_env()
{
	echo "\nUpdating Wiki\n\n";

	disableComposerAuditBlock();

	// build the envs/project/ dir structure
	if (!file_exists(root_web . '/html/composer.json'))
	{
		throw new \RuntimeException("The project dir does not exist - please use create_env to set it up first.");
	}

	// pull the wiki
	$wiki = getWiki();

	// Before pulling the wiki, lets restore composer.json
	allowComposerPlugins();

	pull_project($wiki);

	linkWikiSettings('LocalSettings.php');
	linkWikiSettings('robots.txt');
	linkWikiSettings('llms.txt');

	$components = getWikiComponents();
	foreach ($components as $aComponent)
	{
		if (isset($aComponent['composer']))
			addComponentToComposer($aComponent);
		else
			pull_project($aComponent);
	}

	updateComposer();

	// Upgrade the wiki
	upgradeWiki();

	setOwner();

	$env = getenv('ENV');
	if ($env == 'dev')
	{
		foreach ($components as $aComponent)
		{
			if (isset($aComponent['git']) && preg_match('/:neayi/', $aComponent['git']))
				setOwner(root_web . $aComponent['dest'], '1000');
		}
	}

	echo "\n-- Wiki updated --\n\n";
}

function status_wiki_env()
{
	echo "\nGetting Git status for Wiki\n\n";

	// build the envs/project/ dir structure
	if (!is_dir(root_web . '/html/'))
	{
		throw new \RuntimeException("The project dir does not exist - please use create_env to set it up first. Exiting.");
	}

	$components = getWikiComponents();
	foreach ($components as $aComponent)
	{
		// git clone each component
		git_status_project($aComponent);
	}

	echo "\n-- Wiki Status Done --\n\n";
}

function upgradeWiki()
{
	$wiki_install_dir = getInstallDir();
	changeDir($wiki_install_dir);

	$cmd = 'php maintenance/update.php';
	runCommand($cmd);
}

function getInstallDir()
{
	return root_web . '/html';
}

function getWiki()
{
	// Mediawiki
	$wiki_install_dir = '/html';
	$wiki_version = 'REL1_43';

	return array(	'git' => 'https://github.com/wikimedia/mediawiki.git',
					'dest' => $wiki_install_dir,
					'branch' => $wiki_version);
}

function getWikiComponents()
{
	// Mediawiki
	$wiki_extensions_dir = '/html/extensions';
	$wiki_skins_dir = '/html/skins';
	$wiki_version = 'REL1_43'; // when migrating to 1_36, see page forms

	$components = array();

	// Composer components
	$components[] = array(	'composer' => 'elasticsearch/elasticsearch "^8.1.0"' );
	$components[] = array(	'composer' => 'mediawiki/chameleon-skin "^5.0.1"' ); // https://packagist.org/packages/mediawiki/chameleon-skin
	// $components[] = array(	'composer' => 'mediawiki/semantic-media-wiki "^7.0.0"' ); // https://packagist.org/packages/mediawiki/semantic-media-wiki (To revert when https://github.com/SemanticMediaWiki/SemanticMediaWiki/pull/6997 is merged)
  	$components[] = array(	'composer' => 'mediawiki/maps "^13.0.1"' ); // https://packagist.org/packages/mediawiki/maps
	$components[] = array(	'composer' => 'mediawiki/semantic-result-formats "dev-master"' ); // https://packagist.org/packages/mediawiki/semantic-result-formats (Revert to 5.3.0 when created)
	$components[] = array(	'composer' => 'mediawiki/semantic-scribunto "^3.0.0"' ); // https://packagist.org/packages/mediawiki/semantic-scribunto
	$components[] = array(	'composer' => 'mediawiki/semantic-extra-special-properties "^5.0"' ); // https://packagist.org/packages/mediawiki/semantic-extra-special-properties
	$components[] = array(	'composer' => 'mediawiki/iframe-tag "dev-master"' ); // https://packagist.org/packages/mediawiki/iframe-tag
	$components[] = array(	'composer' => 'mediawiki/page-forms "^6.0.1"' ); // https://packagist.org/packages/mediawiki/page-forms
	$components[] = array(	'composer' => 'handcraftedinthealps/elasticsearch-dsl "^8.1.0"' ); // See https://github.com/Open-CSP/WikiSearch/pull/63
	// $components[] = array(	'composer' => 'open-csp/wiki-search "^8.1.5"' ); // https://packagist.org/packages/open-csp/wiki-search (To revert when fixes for 28, 84 and 86 are merged)
	$components[] = array(	'composer' => 'wikibase-solutions/wiki-search-front "^3.3"' ); // https://packagist.org/packages/wikibase-solutions/wiki-search-front

	// Regular Mediawiki extensions

	// https://www.mediawiki.org/wiki/Extension:GTag
	$components[] = array(	'dest' => $wiki_extensions_dir . '/GTag',
							'git' => 'https://github.com/SkizNet/mediawiki-GTag.git');

	// https://www.mediawiki.org/wiki/Extension:HeadScript
	$components[] = array(	'dest' => $wiki_extensions_dir . '/HeadScript',
							'git' => 'https://github.com/wikimedia/mediawiki-extensions-HeadScript.git',
							'branch' => $wiki_version);

	$components[] = array(	'dest' => $wiki_extensions_dir . '/EmbedVideo',
							'git' => 'https://github.com/StarCitizenWiki/mediawiki-extensions-EmbedVideo.git');

	$components[] = array(	'dest' => $wiki_extensions_dir . '/RelatedArticles',
							'git' => 'https://github.com/wikimedia/mediawiki-extensions-RelatedArticles.git',
							'branch' => $wiki_version);

	$components[] = array(	'dest' => $wiki_extensions_dir . '/Popups',
							'git' => 'https://github.com/wikimedia/mediawiki-extensions-Popups.git',
							'branch' => $wiki_version);

	$components[] = array(	'dest' => $wiki_extensions_dir . '/Description2',
							'git' => 'https://github.com/wikimedia/mediawiki-extensions-Description2.git',
							'branch' => $wiki_version);

	$components[] = array(	'dest' => $wiki_extensions_dir . '/Loops',
							'git' => 'https://github.com/wikimedia/mediawiki-extensions-Loops.git',
							'branch' => $wiki_version);

	$components[] = array(	'dest' => $wiki_extensions_dir . '/Variables',
							'git' => 'https://github.com/wikimedia/mediawiki-extensions-Variables.git',
							'branch' => $wiki_version);

	$components[] = array(	'dest' => $wiki_extensions_dir . '/PluggableAuth',
							'git' => 'https://github.com/wikimedia/mediawiki-extensions-PluggableAuth.git',
							'branch' => $wiki_version);

	$components[] = array(	'dest' => $wiki_extensions_dir . '/Echo',
							'git' => 'https://github.com/wikimedia/mediawiki-extensions-Echo.git',
							'branch' => $wiki_version);

	$components[] = array(	'dest' => $wiki_extensions_dir . '/DeleteBatch',
							'git' => 'https://github.com/wikimedia/mediawiki-extensions-DeleteBatch.git',
							'postinstall' => 'composer',
							'branch' => $wiki_version);

	$components[] = array(	'dest' => $wiki_extensions_dir . '/Disambiguator',
							'git' => 'https://github.com/wikimedia/mediawiki-extensions-Disambiguator.git',
							'branch' => $wiki_version);

	$components[] = array(	'dest' => $wiki_extensions_dir . '/VisualEditor',
							'git' => 'https://github.com/wikimedia/mediawiki-extensions-VisualEditor.git',
							'postinstall' => 'submodules',
							'branch' => $wiki_version);

	$components[] = array(	'dest' => $wiki_extensions_dir . '/VEForAll',
							'git' => 'https://github.com/wikimedia/mediawiki-extensions-VEForAll.git',
							'branch' => $wiki_version);

	$components[] = array(	'dest' => $wiki_extensions_dir . '/UploadWizard',
							'git' => 'https://github.com/wikimedia/mediawiki-extensions-UploadWizard.git',
							'branch' => $wiki_version);

	$components[] = array(	'dest' => $wiki_extensions_dir . '/HidePrefix',
							'git' => 'https://github.com/wikimedia/mediawiki-extensions-HidePrefix.git',
							'branch' => $wiki_version);

	$components[] = array(	'dest' => $wiki_extensions_dir . '/ArrayFunctions',
							'git' => 'https://github.com/wikimedia/mediawiki-extensions-ArrayFunctions.git',
							'branch' => $wiki_version);

	// Other extensions
	$components[] = array(	'dest' => $wiki_extensions_dir . '/Realnames',
							'git' => 'https://github.com/ofbeaton/mediawiki-realnames.git');

	$components[] = array(	'dest' => $wiki_extensions_dir . '/AdminLinks',
							'git' => 'https://github.com/wikimedia/mediawiki-extensions-AdminLinks.git',
							'branch' => $wiki_version);

	$components[] = array(	'dest' => $wiki_extensions_dir . '/UrlShortener',
							'git' => 'https://github.com/wikimedia/mediawiki-extensions-UrlShortener.git',
							'branch' => $wiki_version);

	$components[] = array(	'dest' => $wiki_extensions_dir . '/ChangeAuthor',
							'git' => 'https://github.com/wikimedia/mediawiki-extensions-ChangeAuthor.git',
							'branch' => $wiki_version);

	$components[] = array(	'dest' => $wiki_extensions_dir . '/RottenLinks',
							'git' => 'https://github.com/miraheze/RottenLinks.git');

	$components[] = array(	'dest' => $wiki_extensions_dir . '/SlackNotifications',
							'git' => 'https://github.com/kulttuuri/SlackNotifications.git');

	$components[] = array(	'dest' => $wiki_extensions_dir . '/OpenGraphMeta',
							'git' => 'https://github.com/wikimedia/mediawiki-extensions-OpenGraphMeta.git',
							'branch' => $wiki_version);

	$components[] = array(	'dest' => $wiki_extensions_dir . '/LinkTitles',
							'git' => 'https://github.com/neayi/LinkTitles.git',
							'branch' => 'fix-68');

	$components[] = array(	'dest' => $wiki_extensions_dir . '/Math',
							'git' => 'https://gerrit.wikimedia.org/r/mediawiki/extensions/Math',
							'branch' => $wiki_version);

	// Translation
	// $components[] = array(	'dest' => $wiki_extensions_dir . '/UniversalLanguageSelector',
	// 						'git' => 'https://gerrit.wikimedia.org/r/mediawiki/extensions/UniversalLanguageSelector.git',
	// 						'branch' => $wiki_version,
	// 						'postinstall' => 'composer');
	// $components[] = array(	'dest' => $wiki_extensions_dir . '/Translate',
	// 						'git' => 'https://github.com/wikimedia/mediawiki-extensions-Translate.git',
	// 						'branch' => $wiki_version,
	// 						'postinstall' => 'composer');

	$components[] = array(	'dest' => $wiki_extensions_dir . '/NativeSvgHandler',
							'git' => 'https://github.com/wikimedia/mediawiki-extensions-NativeSvgHandler.git',
							'branch' => $wiki_version);

	$components[] = array(	'dest' => $wiki_extensions_dir . '/CrawlerProtection',
							'git' => 'https://github.com/mywikis/CrawlerProtection.git');

	// Neayi extensions and forks
	$components[] = array(	'dest' => $wiki_extensions_dir . '/WikiSearch',
							'git' => 'https://github.com/neayi/WikiSearch.git',
							'branch' => 'fix28-84-86',
							'postinstall' => 'composer');

	$components[] = array(	'dest' => $wiki_extensions_dir . '/SemanticMediaWiki',
							'git' => 'https://github.com/neayi/SemanticMediaWiki.git',
							'branch' => 'fix6996-getting-ready-for-elasticsearch8-7.2',
							'postinstall' => 'composer');

	$components[] = array(	'dest' => $wiki_extensions_dir . '/WikiSearchMapsLink',
							'git' => 'https://github.com/neayi/WikiSearchMapsLink.git');

	$components[] = array(	'dest' => $wiki_extensions_dir . '/SemanticAPI',
							'git' => 'https://github.com/neayi/mediawiki-extensions-SemanticAPI.git');

	$components[] = array(	'dest' => $wiki_extensions_dir . '/PDFEmbed',
	                        'git' => 'https://github.com/neayi/PDFEmbed.git'); // Forked from https://github.com/miraheze/PDFEmbed.git to remove the check on users

	$components[] = array(	'dest' => $wiki_extensions_dir . '/HitCounters',
							'git' => 'https://github.com/neayi/mediawiki-extensions-HitCounters.git',
							'branch' => 'Neayi1_43',
							'postinstall' => 'composer');

	$components[] = array(	'dest' => $wiki_extensions_dir . '/Link_Attributes',
							'git' => 'https://github.com/neayi/mediawiki-extensions-Link_Attributes.git',
							'branch' => 'Neayi');

	$components[] = array(	'dest' => $wiki_skins_dir . '/skin-neayi',
							'git' => 'https://github.com/neayi/skin-neayi.git');

	$components[] = array(	'dest' => $wiki_extensions_dir . '/Carousel',
							'git' => 'https://github.com/neayi/ext-carousel.git');

	$components[] = array(	'dest' => $wiki_extensions_dir . '/NeayiAuth',
							'git' => 'https://github.com/neayi/NeayiAuth.git',
							'branch' => 'REL1_39',
							'postinstall' => 'composer');

	$components[] = array(	'dest' => $wiki_extensions_dir . '/ConvertPDF2Wiki',
							'git' => 'https://github.com/neayi/mw-convertPDF2Wiki.git');

	// TODO: Create a new repo and get rid of CommentStreams
	$components[] = array(	'dest' => $wiki_extensions_dir . '/DiscourseIntegration',
							'git' => 'https://github.com/neayi/mw-DiscourseIntegration.git',
							'postinstall' => 'submodules',
							'branch' => 'main');

	$components[] = array(	'dest' => $wiki_extensions_dir . '/InputBox',
							'git' => 'https://github.com/neayi/mediawiki-extensions-InputBox.git',
							'branch' => 'REL1_43');

	// TODO: Merge integration-of-discourse in master
	$components[] = array(	'dest' => $wiki_extensions_dir . '/NeayiInteractions',
							'git' => 'https://github.com/neayi/mw-NeayiInteractions.git',
							'branch' => 'integration-of-discourse');

	$components[] = array(	'dest' => $wiki_extensions_dir . '/NeayiNavbar',
							'git' => 'https://github.com/neayi/mw-NeayiNavbar.git');

	$components[] = array(	'dest' => $wiki_extensions_dir . '/NeayiIntroJS',
							'git' => 'https://github.com/neayi/mw-NeayiIntroJS.git');

	$components[] = array(	'dest' => $wiki_extensions_dir . '/NeayiRelatedPages',
							'git' => 'https://github.com/neayi/mw-NeayiRelatedPages.git');

	$components[] = array(	'dest' => $wiki_extensions_dir . '/Piwigo',
							'git' => 'https://github.com/neayi/mw-Piwigo.git');

	$components[] = array(	'dest' => $wiki_extensions_dir . '/WikiSearchLink',
							'git' => 'https://github.com/neayi/mw-WikiSearchLink.git');

	$components[] = array(	'dest' => $wiki_extensions_dir . '/ECharts',
							'git' => 'https://github.com/neayi/mw-echarts.git',
							'postinstall' => 'submodules');

	$components[] = array(	'dest' => $wiki_extensions_dir . '/UploadConvert',
							'git' => 'https://github.com/neayi/mw-uploadconvert.git');

	$components[] = array(	'dest' => $wiki_extensions_dir . '/FleurAgroecologie',
							'git' => 'https://github.com/neayi/mw-fleur-agroecologie.git');

	$components[] = array(	'dest' => $wiki_extensions_dir . '/NeayiSpecialProperties',
							'git' => 'https://github.com/neayi/mw-NeayiSpecialProperties.git');

	$components[] = array(	'dest' => $wiki_extensions_dir . '/NeayiItinera',
							'git' => 'https://github.com/neayi/mw-NeayiItinera.git',
							'postinstall' => 'composer');

	return $components;
}

function linkWikiSettings($file)
{
	$src = root_web . '/config/' . $file;
	$dst = root_web . '/html/' . $file;

	if (!file_exists($src))
	{
		throw new \RuntimeException("could not create symlink from $src");
	}

	$currentLink = @readlink($dst);

	if (!empty($currentLink) && $currentLink != $src)
	{
		// link exists but points to the wrong source
		unlink($dst);
		$currentLink = '';
	}

	if (empty($currentLink) && file_exists($dst))
	{
		// Destination exists but is not a link (may occur with change of underlying filesystems)
		unlink($dst);
		$currentLink = '';
	}

	if (empty($currentLink))
	{
		$cmd = 'ln -s ' . $src . ' ' . $dst;
		runCommand($cmd);
	}

	// Touch the destination file so that the date is updated in any case.
	// Useful for the LocalSettings.php file, it tells Chameleon to check for changes
	// and eventually update the CSS out of the SCSS.
	touch($dst);
}

/**
 * Checkout a project if they don't exist yet
 */
function checkout_project($aComponent, $bForceRemoveFolder = false)
{
	if (!isset($aComponent['git']))
		return;

	if (is_dir(root_web . $aComponent['dest'])) {
		if ($bForceRemoveFolder)
		{
			// remove the existing folder before cloning
			$cmd = 'rm -r ' . root_web . $aComponent['dest'];
			runCommand($cmd);
		}
		else
			throw new \RuntimeException('The dest dir already exists: '. root_web . $aComponent['dest']);
    }

	if (!empty($aComponent['branch']))
		$cmd = 'git clone --depth 1 -q --branch ' . $aComponent['branch'] . ' ' . $aComponent['git'] . ' ' . root_web . $aComponent['dest'];
	else
		$cmd = 'git clone --depth 1 -q ' . $aComponent['git'] . ' ' . root_web . $aComponent['dest'];

	runCommand($cmd);

	if (!empty($aComponent['tag']))
		switchToTag($aComponent);

	setDevSSHRemote($aComponent);

	// run post install steps when required
	if (!empty($aComponent['postinstall']))
	{
		switch ($aComponent['postinstall']) {
			case 'composer':
				installComposer($aComponent);
				break;

			case 'submodules':
				initSubModules(root_web . $aComponent['dest']);
				break;

			default:
				# code...
				break;
		}
	}
}

function pull_project($aComponent)
{
	if (!is_dir(root_web . $aComponent['dest']))
	{
		checkout_project($aComponent);
		return;
	}

	changeDir(root_web . $aComponent['dest']);

	if (!empty($aComponent['tag']))
	{
		// If we are using a tag, then we need to checkout to master first in order to avoid an error
		$cmd = 'git checkout -q master'; // todo : change master with the right branch name
		runCommand($cmd);
	}

	$env = getenv('ENV');
	if ($env == 'dev' && strpos($aComponent['git'], 'https://github.com/neayi') !== false)
	{
		echo "Please pull this repo yourself: " . $aComponent['dest'] . "\n";
	}
	else
	{
		$cmd = 'git config --global --add safe.directory ' . root_web . $aComponent['dest'];
		runCommand($cmd);

		$cmd = 'git pull -q';
		runCommand($cmd);
	}

	// Make sure we are on the right branch:
	if (!empty($aComponent['branch']))
		switchToBranch($aComponent);

	// Make sure we are on the right tag:
	if (!empty($aComponent['tag']))
		switchToTag($aComponent);

	setDevSSHRemote($aComponent);

	// run post install steps when required
	if (!empty($aComponent['postinstall']))
	{
		switch ($aComponent['postinstall']) {
			case 'composer':
				installComposer($aComponent);
				break;

			case 'submodules':
				initSubModules(root_web . $aComponent['dest']);
				break;

			default:
				# code...
				break;
		}
	}
}

/**
 * Make sure the component is on the right branch
 */
function switchToBranch($aComponent)
{
	changeDir(root_web . $aComponent['dest']);

	$cmd = 'git config --global --add safe.directory ' . root_web . $aComponent['dest'];
	runCommand($cmd);

	$cmd = 'git checkout -q ' . $aComponent['branch'];
	runCommand($cmd);
}

/**
 * Make sure the component is on the right tag
 */
function switchToTag($aComponent)
{
	changeDir(root_web . $aComponent['dest']);

	$cmd = 'git checkout -q tags/' . $aComponent['tag'];
	runCommand($cmd);
}

function git_status_project($aComponent)
{
	if (!isset($aComponent['dest']))
		return;

	if (!is_dir(root_web . $aComponent['dest']))
		return;

	changeDir(root_web . $aComponent['dest']);

	$cmd = 'git config core.filemode false';
	runCommand($cmd);

	$cmd = 'git status';
	runCommand($cmd);
}

/**
 * Add a component to the main composer file.
 * Requires a composer update after that.
 */
function addComponentToComposer($aComponent)
{
	$wiki_install_dir = getInstallDir();

	$cmd = "COMPOSER=composer.local.json composer require --no-interaction --no-update " . $aComponent['composer'];

	changeDir($wiki_install_dir);
	runCommand($cmd);
}


/**
 * Specifically allow some plugins
 */
function allowComposerPlugins()
{
	$wiki_install_dir = getInstallDir();

	$composerInit = <<<COMPOSER
{
	"config": {
		"optimize-autoloader": true,
		"prepend-autoloader": false,
		"allow-plugins": {
				"composer/package-versions-deprecated": true,
				"wikimedia/composer-merge-plugin": true,
				"composer/installers": true
		}
	}
}
COMPOSER;

	file_put_contents($wiki_install_dir . '/composer.local.json', $composerInit);
}

/**
 * Composer 2.9+ blocks installing/updating any package flagged by a security advisory,
 * even when the flagged package (eg. squizlabs/php_codesniffer, a dev-only lint tool with
 * no runtime impact) is affected across a broad range of its versions. We can't patch the
 * composer.json of every third-party extension we don't control, so disable the block
 * globally for this container/build instead - mirrors what MediaWiki core's own
 * composer.json already sets for itself (see html/composer.json's "audit" config).
 *
 * Note: on Composer 2.9.1 the `composer config` CLI command rejects "audit.block-insecure"
 * as an unrecognised key, even though the installer/solver does honour it when present in
 * composer.json/config.json. So we write the global config.json directly instead of
 * shelling out to `composer config --global`.
 */
function disableComposerAuditBlock()
{
	$composerHome = trim(shell_exec('composer config --global home 2>/dev/null'));
	if (empty($composerHome))
		return;

	if (!is_dir($composerHome))
		mkdir($composerHome, 0777, true);

	$configFile = $composerHome . '/config.json';

	$config = array();
	if (file_exists($configFile))
		$config = json_decode(file_get_contents($configFile), true);

	if (!is_array($config))
		$config = array();

	$config['config']['audit']['block-insecure'] = false;

	file_put_contents($configFile, json_encode($config, JSON_PRETTY_PRINT | JSON_UNESCAPED_SLASHES) . "\n");
}



/**
 * Updates composer
 */
function updateComposer()
{
	$wiki_install_dir = getInstallDir();

	$env = getenv('ENV');
	if ($env == 'dev')
		$cmd = "composer update --no-cache --no-progress --no-interaction";
	else
		$cmd = "composer update --no-cache --no-progress --no-interaction --no-dev --optimize-autoloader";

	echo "\nUpdating components with composer in $wiki_install_dir\n";

	changeDir($wiki_install_dir);
	runCommand($cmd);
}

function installComposer($aComponent)
{
	if (!file_exists(root_web . $aComponent['dest'] . '/composer.json'))
	{
		throw new \RuntimeException(root_web . $aComponent['dest'] . "/composer.json not found - could not run composer");
	}

	$dir = root_web . $aComponent['dest'];

	echo "\nInstalling components with composer in $dir\n";

	$env = getenv('ENV');
	if ($env == 'dev')
		$cmd = "composer install --no-cache --no-progress --no-interaction";
	else
		$cmd = "composer install --no-cache --no-progress --no-interaction --no-dev --optimize-autoloader";

	changeDir($dir);
	runCommand($cmd);
}

function initWikiSubModules($dir)
{
	changeDir($dir);

	$cmd = 'git submodule init';
	runCommand($cmd);

	// Remove unwanted extensions:
	$unwantedExtensions = array('extensions/AbuseFilter',
								'extensions/CiteThisPage',
								'extensions/CodeEditor',
								'extensions/ConfirmEdit',
								'extensions/Gadgets',
								'extensions/ImageMap',
								'extensions/InputBox',
								'extensions/Interwiki',
								'extensions/Nuke',
								'extensions/OATHAuth',
								'extensions/Math',
								'extensions/Poem',
								'extensions/SecureLinkFixer',
								'extensions/SpamBlacklist',
								'extensions/SyntaxHighlight_GeSHi',
								'extensions/TitleBlacklist',
								'extensions/WikiEditor',
								'extensions/VisualEditor',
								'skins/MinervaNeue',
								'skins/MonoBook',
								'skins/Timeless',
								'skins/Vector');
	foreach ($unwantedExtensions as $anUnwantedExtension)
	{
		$cmd = "git submodule deinit $anUnwantedExtension";
		runCommand($cmd);
	}

	$cmd = 'git submodule update';
	runCommand($cmd);
}

function initSubModules($dir)
{
	changeDir($dir);

	$cmd = 'git submodule update --init';
	runCommand($cmd);
}

function runCommand($cmd)
{
	echo $cmd . "\n";

	if ($GLOBALS['dry_run'])
		return '';

	$return_var = 0;
	passthru($cmd, $return_var);

	if ($return_var !== 0)
	{
		$cwd = getcwd();
		throw new \RuntimeException("Error while executing: $cmd in $cwd");
	}
}

function changeDir($newWorkingDir)
{
	echo "Working in $newWorkingDir\n";
	chdir($newWorkingDir);
}

function echoUsageAndExit()
{
	echo "Usage: build_project.php [--update] [--create-env] [--status]\n";
	exit(0);
}

function setOwner($dir = '', $owner = 'www-data')
{
	if (empty($dir))
		$dir = getInstallDir();

	changeDir($dir);
	$cmd = "chown -R $owner:$owner .";
	runCommand($cmd);
}

/**
 * On dev environments, we set the GIT origin to SSH instead of HTTP
 */
function setDevSSHRemote($aComponent)
{
	$env = getenv('ENV');
	if ($env != 'dev')
		return;

	if (strpos($aComponent['git'], 'https://github.com/neayi') === false)
		return;

	changeDir(root_web . $aComponent['dest']);

	$git = preg_replace('@^.*https://github.com/neayi@', 'git@github.com:neayi', $aComponent['git']);

	$cmd = 'git config --global --add safe.directory ' . root_web . $aComponent['dest'];
	runCommand($cmd);

	$cmd = 'git remote set-url origin ' . $git;
	runCommand($cmd);
}
