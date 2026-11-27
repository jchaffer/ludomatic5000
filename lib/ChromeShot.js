"use strict";

/**
 * Rendering backend built on headless Chrome.
 *
 * Stands in for the 'wkhtmltoimage' and 'wkhtmltopdf' modules, which drive
 * binaries that are x86_64-only on macOS and so cannot run on Apple Silicon
 * without Rosetta. Chrome is a universal binary, so this keeps 'ludo draw'
 * working natively. generate() matches the signature of
 * wkhtmltoimage.generate() so that commands.js can swap one for the other.
 *
 * Unlike those wrappers, this reports failures: the callback gets an Error
 * when Chrome exits non-zero or writes no file, rather than letting a failed
 * render look like a successful one.
 */

var spawn = require("child_process").spawn;
var fs = require("fs-extra");
var os = require("os");
var path = require("path");

//where Chrome usually lives, most preferred first
var CHROME_PATHS = [
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    "/Applications/Chromium.app/Contents/MacOS/Chromium",
    "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge",
    "/usr/bin/google-chrome",
    "/usr/bin/chromium",
    "/usr/bin/chromium-browser"
];

//how long a page gets to settle before it is captured, and how long the whole
//render gets before we give up on it
var VIRTUAL_TIME_BUDGET = 15000;
var KILL_TIMEOUT = 60000;

/**
 * Locates the Chrome executable, preferring an explicit CHROME_BIN.
 */
function findChrome(){
    var candidates = process.env.CHROME_BIN ?
        [process.env.CHROME_BIN].concat(CHROME_PATHS) : CHROME_PATHS;
    for(var i=0;i<candidates.length;i++){
        if(fs.existsSync(candidates[i])){
            return candidates[i];
        }
    }
    return null;
}

/**
 * Runs Chrome once and reports whether it wrote the file it was asked for.
 *
 * The extra arguments are whatever the particular job needs; everything to do
 * with finding Chrome, isolating its profile, timing out and checking the
 * result is handled here.
 */
function run(url, output, extraArgs, callback){
    callback = callback || function(){};

    var chrome = findChrome();
    if(!chrome){
        callback(new Error("Could not find Chrome. Install Google Chrome or set CHROME_BIN."));
        return;
    }

    //a throwaway profile per run, so that these never collide with each other
    //or with the copy of Chrome the user already has open
    var profileDir = fs.mkdtempSync(path.join(os.tmpdir(), "ludo-chrome-"));

    //clear any file left over from an earlier run, so that a stale one cannot
    //make a failed render look like it succeeded
    fs.removeSync(output);

    var args = [
        "--headless",
        "--disable-gpu",
        "--hide-scrollbars",
        "--user-data-dir=" + profileDir,
        "--virtual-time-budget=" + VIRTUAL_TIME_BUDGET
    ].concat(extraArgs, [url]);

    //no shell, so paths with spaces need no quoting and cannot be reinterpreted
    var child = spawn(chrome, args, {stdio:["ignore","ignore","pipe"]});

    var stderr = "";
    child.stderr.on("data", function(chunk){
        stderr += chunk.toString();
    });

    var timer = setTimeout(function(){
        child.kill("SIGKILL");
    }, KILL_TIMEOUT);

    var done = function(err){
        clearTimeout(timer);
        fs.remove(profileDir, function(){});
        callback(err || null);
    };

    var detail = function(){
        return stderr ? "\n" + stderr.trim() : "";
    };

    child.on("error", function(err){
        done(err);
    });

    child.on("exit", function(code, signal){
        if(signal){
            done(new Error("Chrome was killed (" + signal + ") rendering " + url));
        }
        else if(code !== 0){
            done(new Error("Chrome exited with code " + code + " rendering " + url + detail()));
        }
        else if(!fs.existsSync(output)){
            done(new Error("Chrome wrote no file for " + url + detail()));
        }
        else{
            done(null);
        }
    });
}

/**
 * Renders a url to a png file.
 *
 * Options mirror the subset of wkhtmltoimage options that ludo uses:
 * width, height and output. The callback is given an Error or null.
 */
function generate(url, options, callback){
    options = options || {};
    run(url, options.output, [
        "--default-background-color=FFFFFFFF",
        "--window-size=" + options.width + "," + options.height,
        "--screenshot=" + options.output
    ], callback);
}

/**
 * Renders a url to a pdf file.
 *
 * Chrome takes the page size and margins from the document's @page rule
 * rather than from the command line, so the layout template is what decides
 * those. The callback is given an Error or null.
 */
function printPdf(url, options, callback){
    options = options || {};
    run(url, options.output, [
        "--no-pdf-header-footer",
        "--print-to-pdf=" + options.output
    ], callback);
}

exports.generate = generate;
exports.printPdf = printPdf;
exports.findChrome = findChrome;
